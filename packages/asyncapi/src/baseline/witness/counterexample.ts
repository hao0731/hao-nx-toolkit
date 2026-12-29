import type { PayloadDirection, PayloadFinding } from '../payload-analyzer';
import { pointerSegment } from '../pointer';
import {
  collectionKeywords,
  objectProperties,
  propertySchema,
  requiredNames,
  validCollectionConstraints,
} from '../schema/collection';
import { isSchemaAnnotation } from '../schema/composition';
import { schemaValuesEqual } from '../schema/equality';
import { range, stringKeywords } from '../schema/length';
import {
  numericContains,
  numericKeywords,
  numericSet,
} from '../schema/numeric';
import { permitsKind, validValueConstraints } from '../schema/scalar';

type Schema = Record<string, unknown>;
type Value =
  null | boolean | string | number | Value[] | { [key: string]: Value };

function record(value: unknown): Schema | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Schema)
    : undefined;
}

const scalarKeywords = new Set<string>([
  'type',
  'enum',
  'const',
  ...numericKeywords,
  ...stringKeywords,
]);
const supported = new Set([
  ...scalarKeywords,
  ...collectionKeywords,
  'items',
  'properties',
  'required',
  'additionalProperties',
]);

type Budget = { remaining: number };
const maxDepth = 16;
const maxVisits = 512;
const maxMembers = 32;
const maxStringLength = 1024;

function supportedNode(node: Schema) {
  return (
    validValueConstraints(node) &&
    validCollectionConstraints(node) &&
    (node.required === undefined ||
      (Array.isArray(node.required) &&
        node.required.every((name) => typeof name === 'string'))) &&
    (node.properties === undefined || record(node.properties) !== undefined) &&
    [node.additionalProperties, node.items].every(
      (child) =>
        child === undefined ||
        typeof child === 'boolean' ||
        record(child) !== undefined,
    ) &&
    Object.keys(node).every(
      (key) => supported.has(key) || isSchemaAnnotation(node, key),
    )
  );
}

function itemSchema(node: Schema) {
  return node.items === undefined ? true : node.items;
}

function validates(
  schema: unknown,
  value: Value,
  depth = 0,
  budget: Budget = { remaining: maxVisits },
): boolean | undefined {
  if (depth >= maxDepth || --budget.remaining < 0) return undefined;
  if (schema === true || schema === false) return schema;
  const node = record(schema);
  if (!node || !supportedNode(node)) return undefined;
  if (Array.isArray(node.enum) && !node.enum.includes(value)) return false;
  if (node.const !== undefined && node.const !== value) return false;
  if (value === null) return permitsKind(node, 'null');
  if (typeof value === 'boolean') return permitsKind(node, 'boolean');
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      validates(itemSchema(node), item, depth + 1, budget),
    );
    if (items.includes(undefined)) return undefined;
    const { min, max } = range(node, 'minItems', 'maxItems');
    return (
      permitsKind(node, 'array') &&
      value.length >= min &&
      value.length <= max &&
      items.every(Boolean) &&
      (node.uniqueItems !== true ||
        !value.some((item, index) =>
          value.slice(0, index).some((other) => schemaValuesEqual(item, other)),
        ))
    );
  }
  if (typeof value === 'number') {
    const kind = Number.isInteger(value) ? 'integer' : 'fractional';
    return (
      Number.isFinite(value) &&
      permitsKind(node, kind) &&
      numericContains(numericSet(node, kind), value)
    );
  }
  if (typeof value === 'string') {
    const length = Array.from(value).length;
    const { min, max } = range(node, 'minLength', 'maxLength');
    return permitsKind(node, 'string') && length >= min && length <= max;
  }

  const entries = Object.entries(value);
  const { min, max } = range(node, 'minProperties', 'maxProperties');
  let valid =
    permitsKind(node, 'object') &&
    entries.length >= min &&
    entries.length <= max &&
    requiredNames(node).every((name) => Object.hasOwn(value, name));
  for (const [name, member] of entries) {
    const result = validates(
      propertySchema(node, name),
      member,
      depth + 1,
      budget,
    );
    if (result === undefined) return undefined;
    valid &&= result;
  }
  return valid;
}

function numbers(schema: Schema, limit: unknown) {
  const bounds = [
    schema.minimum,
    schema.maximum,
    schema.exclusiveMinimum,
    schema.exclusiveMaximum,
    limit,
  ].filter((value): value is number => typeof value === 'number');
  const middle = bounds.flatMap((left, index) =>
    bounds.slice(index + 1).map((right) => left / 2 + right / 2),
  );
  const nearby = bounds.flatMap((value) => {
    const offset = Math.max(Number.MIN_VALUE, Math.abs(value) * Number.EPSILON);
    return [
      value,
      value - offset,
      value + offset,
      Math.floor(value) + 1,
      Math.ceil(value) - 1,
    ];
  });
  const steps =
    typeof schema.multipleOf === 'number' ? [schema.multipleOf] : [];
  const lattice = steps.flatMap((step) =>
    [0, ...bounds].flatMap((value) => {
      const index = Math.floor(value / step);
      return [index - 1, index, index + 1, index + 2].flatMap((multiple) => {
        const approximate = multiple * step;
        return [approximate, Number(approximate.toPrecision(15))];
      });
    }),
  );
  return [...new Set([0, 1, -1, 0.5, ...nearby, ...middle, ...lattice])].filter(
    Number.isFinite,
  );
}

function strings(schema: Schema, limit: unknown) {
  const { min, max } = range(schema, 'minLength', 'maxLength');
  const counts = [
    min,
    max,
    ...(typeof limit === 'number' ? [limit - 1, limit + 1] : []),
  ];
  return counts
    .filter(
      (count) =>
        Number.isInteger(count) && count >= 0 && count <= maxStringLength,
    )
    .map((count) => 'x'.repeat(count));
}

function construct(
  schema: unknown,
  path: string[],
  limit: unknown,
  depth = 0,
  budget: Budget = { remaining: maxVisits },
  excluded: readonly Value[] = [],
): Value | undefined {
  if (depth >= maxDepth || --budget.remaining < 0) return undefined;
  const node = schema === true ? {} : record(schema);
  if (!node || !supportedNode(node)) return undefined;
  const keyword = path.length === 1 ? path[0] : undefined;
  const scalar = [
    null,
    false,
    true,
    ...numbers(node, limit),
    ...strings(node, limit),
  ];
  const finite =
    node.const !== undefined
      ? [node.const]
      : Array.isArray(node.enum)
        ? node.enum
        : scalar;
  const scalarChange = keyword !== undefined && scalarKeywords.has(keyword);
  const rejected = (value: Value) =>
    !excluded.some((other) => schemaValuesEqual(other, value)) &&
    (!scalarChange || validates({ [keyword]: limit }, value) === false);
  if (!path.length || scalarChange) {
    const candidate = finite
      .map((value) => (value === 0 ? 0 : value))
      .find(
        (value): value is Value =>
          (typeof value !== 'string' || value.length <= maxStringLength) &&
          validates(node, value as Value) === true &&
          rejected(value as Value),
      );
    if (candidate !== undefined) return candidate;
  }
  const buildCollection = !path.length || scalarChange;
  if (path[0] === 'items' || (buildCollection && permitsKind(node, 'array'))) {
    const { min, max } = range(node, 'minItems', 'maxItems');
    const count = Math.max(path[0] === 'items' ? 1 : 0, min);
    if (count > Math.min(max, maxMembers)) return undefined;
    const items: Value[] = [];
    for (let index = 0; index < count; index++) {
      const item = construct(
        itemSchema(node),
        path[0] === 'items' && index === 0 ? path.slice(1) : [],
        limit,
        depth + 1,
        budget,
        node.uniqueItems === true ? items : [],
      );
      if (item === undefined) return undefined;
      items.push(item);
    }
    if (rejected(items)) return items;
    if (path[0] === 'items') return undefined;
  }

  if (!buildCollection && path[0] !== 'properties' && keyword !== 'required')
    return undefined;
  const omissions =
    keyword === 'required'
      ? requiredNames({ required: limit }).filter(
          (name) => !requiredNames(node).includes(name),
        )
      : [undefined];
  for (const omit of omissions.slice(0, maxMembers)) {
    const candidate = constructObject(node, path, limit, depth, budget, omit);
    if (candidate !== undefined && rejected(candidate)) return candidate;
  }
  return undefined;
}

function constructObject(
  node: Schema,
  path: string[],
  limit: unknown,
  depth: number,
  budget: Budget,
  omit?: string,
): Value | undefined {
  if (!permitsKind(node, 'object')) return undefined;
  const property = path[0] === 'properties' ? path[1] : undefined;
  const names = new Set([
    ...requiredNames(node),
    ...(property === undefined ? [] : [property]),
  ]);
  const { min, max } = range(node, 'minProperties', 'maxProperties');
  if (Math.max(min, names.size) > Math.min(maxMembers, max)) return undefined;
  const entries = new Map<string, Value>();
  for (const name of names) {
    const child = construct(
      propertySchema(node, name),
      name === property ? path.slice(2) : [],
      limit,
      depth + 1,
      budget,
    );
    if (child === undefined) return undefined;
    entries.set(name, child);
  }

  const declared = objectProperties(node);
  for (const name of Object.keys(declared)) {
    if (entries.size >= min) break;
    if (name === omit || entries.has(name)) continue;
    const child = construct(declared[name], [], undefined, depth + 1, budget);
    if (child !== undefined) entries.set(name, child);
  }
  while (entries.size < min) {
    const extra = construct(
      node.additionalProperties ?? true,
      [],
      undefined,
      depth + 1,
      budget,
    );
    if (extra === undefined) return undefined;
    let name = 'extra' + entries.size;
    while (name === omit || entries.has(name) || Object.hasOwn(declared, name))
      name += '_';
    entries.set(name, extra);
  }
  return Object.fromEntries(entries);
}

function constraintAt(schema: unknown, path: string[]) {
  const constraint = path.reduce<unknown>((value, key) => {
    const node = record(value);
    return node && Object.hasOwn(node, key) ? node[key] : undefined;
  }, schema);
  return jsonScalar(constraint) ||
    (Array.isArray(constraint) && constraint.every(jsonScalar))
    ? constraint
    : undefined;
}

function jsonScalar(value: unknown) {
  return (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

export interface CounterexampleEvidence {
  counterexample?: Value;
  counterexampleReason?: string;
  changedConstraint?: { before?: unknown; after?: unknown };
}

export function counterexampleEvidence(
  before: unknown,
  after: unknown,
  direction: PayloadDirection | undefined,
  { path, result }: PayloadFinding,
): CounterexampleEvidence {
  const steps = path.slice(1).split('/').map(pointerSegment);
  const changedConstraint = {
    before: constraintAt(before, steps),
    after: constraintAt(after, steps),
  };
  const evidence =
    changedConstraint.before === undefined &&
    changedConstraint.after === undefined
      ? {}
      : { changedConstraint };
  if (result === 'unknown' || !direction) {
    return {
      ...evidence,
      counterexampleReason:
        'The semantic change remains unresolved, so no counterexample was established.',
    };
  }
  if (result === 'compatible') {
    return {
      ...evidence,
      counterexampleReason:
        'Schema analysis found no rejected value in this direction.',
    };
  }
  const [source, target, targetConstraint] =
    direction === 'send'
      ? ([after, before, changedConstraint.before] as const)
      : ([before, after, changedConstraint.after] as const);
  const candidate = construct(source, steps, targetConstraint);
  if (
    candidate !== undefined &&
    validates(source, candidate) === true &&
    validates(target, candidate) === false
  ) {
    return { ...evidence, counterexample: candidate };
  }
  return {
    ...evidence,
    counterexampleReason:
      'No candidate could be validated as accepted by the source and rejected by the target within the supported schema and size limits.',
  };
}
