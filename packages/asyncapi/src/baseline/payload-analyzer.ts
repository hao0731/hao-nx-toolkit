import { isDeepStrictEqual } from 'node:util';
import { pointer } from './pointer';
import { range } from './schema/length';
import {
  additionalSchema,
  arrayPopulation,
  collectionKeywords,
  objectPopulation,
  objectProperties,
  populationFeasibility,
  populationFits,
  propertySchema,
  requiredNames,
  validCollectionConstraints,
  type Capacity,
  type Population,
} from './schema/collection';
import {
  canContainCollection,
  scalarCardinality,
  scalarSubset,
  validValueConstraints,
  valueKeywords,
  valueRule,
} from './schema/scalar';

export type PayloadDirection = 'send' | 'receive';
export type PayloadCompatibility = 'compatible' | 'incompatible' | 'unknown';

export interface PayloadInput {
  before: unknown;
  after: unknown;
  schemaFormat?: string;
  direction: PayloadDirection;
}

export interface PayloadFinding {
  result: PayloadCompatibility;
  path: string;
  ruleId: string;
  reason: string;
  coveredPaths: string[];
}

export interface PayloadAnalyzer {
  name: string;
  version: string;
  analyze(input: PayloadInput): PayloadFinding[];
}

function schemaRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringEnum(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  );
}

function compareValues(
  before: Schema,
  after: Schema,
  direction: PayloadDirection,
  path: string,
  ancestors: readonly Schema[],
): PayloadFinding[] {
  const changed = valueKeywords.filter(
    (key) => !isDeepStrictEqual(before[key], after[key]),
  );
  if (changed.length === 0) return [];
  const [source, target] =
    direction === 'send' ? [after, before] : [before, after];
  let fits =
    validValueConstraints(source) && validValueConstraints(target)
      ? scalarSubset(source, target)
      : undefined;
  if (fits !== undefined) {
    for (const kind of ['array', 'object'] as const) {
      if (
        !canContainCollection(source, kind) ||
        canContainCollection(target, kind)
      )
        continue;
      const possible = populationFeasibility(
        collectionPopulation(source, kind, ancestors),
      );
      if (possible === 'feasible') fits = false;
      else if (possible === 'unknown' && fits) fits = undefined;
    }
  }
  const result =
    fits === undefined ? 'unknown' : fits ? 'compatible' : 'incompatible';
  return changed.map((key) =>
    finding(
      result,
      path + pointer(key),
      valueRule(key),
      key === 'type'
        ? `The ${direction} payload type changed from ${String(before.type)} to ${String(after.type)}.`
        : `The ${direction} payload constraint "${key}" changed.${fits === undefined ? '' : fits ? ' The target accepts the source values.' : ' The source permits values the target rejects.'}`,
    ),
  );
}

type Schema = Record<string, unknown>;

function finding(
  result: PayloadCompatibility,
  path: string,
  ruleId: string,
  reason: string,
): PayloadFinding {
  return {
    result,
    path,
    ruleId,
    reason,
    coveredPaths: result === 'unknown' ? [] : [path],
  };
}

const annotations = new Set([
  '$comment',
  'title',
  'description',
  'default',
  'examples',
  'externalDocs',
  'deprecated',
  'x-parser-schema-id',
]);
const constraints = new Set([
  ...valueKeywords,
  ...collectionKeywords,
  'properties',
  'required',
  'additionalProperties',
  'items',
]);

type Feasibility = 'feasible' | 'empty' | 'unknown';
const emptyCapacity: Capacity = { known: 0, possible: 0 };
const unknownCapacity: Capacity = { known: 0, possible: Infinity };

function collectionPopulation(
  schema: Schema,
  kind: 'object' | 'array',
  ancestors: readonly Schema[],
  presence?: { name: string; present: boolean },
): Population {
  const children = [...ancestors, schema];
  const capacity = (child: unknown) => schemaCapacity(child, children);
  return kind === 'object'
    ? objectPopulation(schema, capacity, presence)
    : arrayPopulation(schema, capacity(schema.items ?? true));
}

function schemaCapacity(
  value: unknown,
  ancestors: readonly Schema[],
): Capacity {
  if (value === false) return emptyCapacity;
  if (value === true) return { known: Infinity, possible: Infinity };
  const schema = schemaRecord(value);
  if (!schema || ancestors.includes(schema) || hasUnsupportedConstraint(schema))
    return unknownCapacity;
  const count = scalarCardinality(schema);
  const capacity: Capacity = { known: count, possible: count };
  for (const kind of ['object', 'array'] as const) {
    if (!canContainCollection(schema, kind)) continue;
    const population = collectionPopulation(schema, kind, ancestors);
    if (populationFeasibility(population) === 'empty') continue;
    if (populationFeasibility(population) === 'feasible') capacity.known++;
    capacity.possible += population.possible.max === 0 ? 1 : Infinity;
  }
  return capacity;
}

function schemaFeasibility(
  value: unknown,
  ancestors: readonly Schema[],
): Feasibility {
  const { known, possible } = schemaCapacity(value, ancestors);
  return known > 0 ? 'feasible' : possible > 0 ? 'unknown' : 'empty';
}

function resultFor(fits: boolean | undefined): PayloadCompatibility {
  return fits === undefined ? 'unknown' : fits ? 'compatible' : 'incompatible';
}

function resultOf(findings: readonly PayloadFinding[]): PayloadCompatibility {
  if (findings.some(({ result }) => result === 'incompatible'))
    return 'incompatible';
  return findings.some(({ result }) => result === 'unknown')
    ? 'unknown'
    : 'compatible';
}

function supportedSchema(
  value: unknown,
  ancestors: readonly Schema[],
): boolean {
  if (typeof value === 'boolean') return true;
  const schema = schemaRecord(value);
  if (!schema || ancestors.includes(schema) || hasUnsupportedConstraint(schema))
    return false;
  const children = [...ancestors, schema];
  return (
    (schema.items === undefined || supportedSchema(schema.items, children)) &&
    supportedSchema(additionalSchema(schema), children) &&
    Object.values(objectProperties(schema)).every((child) =>
      supportedSchema(child, children),
    )
  );
}

function compareSchemaAlternative(
  before: unknown,
  after: unknown,
  direction: PayloadDirection,
  path: string,
  ruleId: string,
  reason: string,
  reachability: Feasibility,
  ancestors: readonly Schema[],
): PayloadFinding {
  const [source, target] =
    direction === 'send' ? [after, before] : [before, after];
  let result: PayloadCompatibility;
  if (
    !supportedSchema(source, ancestors) ||
    !supportedSchema(target, ancestors)
  )
    result = 'unknown';
  else if (source === false || target === true) result = 'compatible';
  else if (target === false) {
    const feasible = schemaFeasibility(source, ancestors);
    result =
      feasible === 'empty'
        ? 'compatible'
        : feasible === 'unknown'
          ? 'unknown'
          : 'incompatible';
  } else {
    result = resultOf(
      walkSchemas(
        before === true ? {} : before,
        after === true ? {} : after,
        direction,
        path,
        ancestors,
      ),
    );
  }
  return accountForFeasibility(
    [finding(result, path, ruleId, reason)],
    reachability,
    'The source cannot contain a value at this location.',
  )[0];
}

function cardinalityFindings(
  before: Schema,
  after: Schema,
  path: string,
  kind: 'object' | 'array',
  population: Population,
  source: Schema,
  target: Schema,
): PayloadFinding[] {
  const keys =
    kind === 'array'
      ? (['minItems', 'maxItems', 'uniqueItems'] as const)
      : (['minProperties', 'maxProperties'] as const);
  const sizeFits = populationFits(population, range(target, keys[0], keys[1]));
  const duplicates =
    source.uniqueItems !== true && target.uniqueItems === true
      ? populationFeasibility(population, 2)
      : 'empty';
  return keys.flatMap((key) => {
    if (isDeepStrictEqual(before[key], after[key])) return [];
    const fits =
      key === 'uniqueItems'
        ? duplicates === 'empty'
          ? true
          : duplicates === 'feasible'
            ? false
            : undefined
        : sizeFits;
    return [
      finding(
        resultFor(fits),
        path + pointer(key),
        'payload-collection-constraint-changed',
        `The payload collection constraint "${key}" changed.`,
      ),
    ];
  });
}

function compareKeywords(before: Schema, after: Schema, path: string) {
  const findings: PayloadFinding[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (constraints.has(key) || isDeepStrictEqual(before[key], after[key]))
      continue;
    const annotation = annotations.has(key);
    findings.push(
      finding(
        annotation ? 'compatible' : 'unknown',
        path + pointer(key),
        annotation
          ? 'payload-annotation-changed'
          : 'payload-keyword-unsupported',
        annotation
          ? `Schema annotation "${key}" changed.`
          : `Schema keyword "${key}" is outside the supported subset.`,
      ),
    );
  }
  return findings;
}

function compareObject(
  before: Schema,
  after: Schema,
  direction: PayloadDirection,
  path: string,
  ancestors: readonly Schema[],
  population: Population,
): PayloadFinding[] {
  const [source, target] =
    direction === 'send' ? [after, before] : [before, after];
  const children = [...ancestors, before, after];
  const findings: PayloadFinding[] = [];
  const applicable = canContainCollection(source, 'object');
  const sourceReach = (name: string, present: boolean): Feasibility =>
    !applicable
      ? 'empty'
      : populationFeasibility(
          collectionPopulation(source, 'object', ancestors, { name, present }),
        );

  if (!isDeepStrictEqual(before.required, after.required)) {
    const omissions = requiredNames(target)
      .filter((name) => !requiredNames(source).includes(name))
      .map((name) => sourceReach(name, false));
    const result = omissions.includes('feasible')
      ? 'incompatible'
      : omissions.includes('unknown')
        ? 'unknown'
        : 'compatible';
    findings.push(
      finding(
        result,
        path + '/required',
        'payload-required-changed',
        'The required properties changed.',
      ),
    );
  }

  if (
    !isDeepStrictEqual(before.additionalProperties, after.additionalProperties)
  ) {
    // Use a name absent from both explicit property maps. It must be reachable
    // in the source independently of how either revision treats known keys.
    const occupied = new Set([
      ...Object.keys(objectProperties(before)),
      ...Object.keys(objectProperties(after)),
      ...requiredNames(before),
      ...requiredNames(after),
    ]);
    let extra = '';
    while (occupied.has(extra)) extra += '.';
    findings.push(
      compareSchemaAlternative(
        additionalSchema(before),
        additionalSchema(after),
        direction,
        path + '/additionalProperties',
        'payload-additional-properties-changed',
        'The allowed values of additional properties changed.',
        sourceReach(extra, true),
        children,
      ),
    );
  }

  const propertyFindings: PayloadFinding[] = [];
  const names = new Set([
    ...Object.keys(objectProperties(before)),
    ...Object.keys(objectProperties(after)),
  ]);
  for (const name of names) {
    const at = path + '/properties' + pointer(name);
    const previous = propertySchema(before, name);
    const current = propertySchema(after, name);
    if (
      Object.hasOwn(objectProperties(before), name) &&
      Object.hasOwn(objectProperties(after), name) &&
      schemaRecord(previous) &&
      schemaRecord(current)
    ) {
      if (isDeepStrictEqual(previous, current)) continue;
      propertyFindings.push(
        ...accountForFeasibility(
          walkSchemas(previous, current, direction, at, children),
          sourceReach(name, true),
          'The source cannot contain this property.',
        ),
      );
      continue;
    }
    propertyFindings.push(
      compareSchemaAlternative(
        previous,
        current,
        direction,
        at,
        'payload-property-changed',
        `The permitted values for property "${name}" changed.`,
        sourceReach(name, true),
        children,
      ),
    );
  }

  if ((before.properties === undefined) !== (after.properties === undefined)) {
    findings.push(
      finding(
        propertyFindings.some(({ result }) => result === 'unknown')
          ? 'unknown'
          : resultOf(propertyFindings),
        path + '/properties',
        'payload-properties-changed',
        'The declared property map changed.',
      ),
    );
  } else {
    findings.push(...propertyFindings);
  }
  findings.push(
    ...cardinalityFindings(
      before,
      after,
      path,
      'object',
      population,
      source,
      target,
    ),
  );
  return findings;
}

function accountForFeasibility(
  findings: PayloadFinding[],
  feasibility: Feasibility,
  emptyReason: string,
): PayloadFinding[] {
  if (feasibility === 'feasible') return findings;
  return findings.map((result) => {
    if (result.result !== 'incompatible') return result;
    return feasibility === 'empty'
      ? { ...result, result: 'compatible', reason: emptyReason }
      : finding(
          'unknown',
          result.path,
          'payload-constraint-unsupported',
          'The source required property constraints may prevent a counterexample.',
        );
  });
}

function hasUnsupportedConstraint(schema: Schema) {
  return (
    !validValueConstraints(schema) ||
    !validCollectionConstraints(schema) ||
    (schema.required !== undefined && !stringEnum(schema.required)) ||
    Object.keys(schema).some(
      (key) => !constraints.has(key) && !annotations.has(key),
    )
  );
}

function walkSchemas(
  before: unknown,
  after: unknown,
  direction: PayloadDirection,
  path = '',
  ancestors: readonly Schema[] = [],
): PayloadFinding[] {
  if (isDeepStrictEqual(before, after)) return [];
  const oldSchema = schemaRecord(before);
  const newSchema = schemaRecord(after);
  if (
    !oldSchema ||
    !newSchema ||
    ancestors.includes(oldSchema) ||
    ancestors.includes(newSchema)
  )
    return [
      finding(
        'unknown',
        path,
        'payload-schema-unsupported',
        'Expected a non-recursive Schema Object.',
      ),
    ];

  const findings = compareValues(
    oldSchema,
    newSchema,
    direction,
    path,
    ancestors,
  );
  const children = [...ancestors, oldSchema, newSchema];
  const [source, target] =
    direction === 'send' ? [newSchema, oldSchema] : [oldSchema, newSchema];
  const empty: Population = {
    known: { min: 0, max: -1 },
    possible: { min: 0, max: -1 },
  };
  const arrays = canContainCollection(source, 'array')
    ? collectionPopulation(source, 'array', ancestors)
    : empty;
  const itemsReach = populationFeasibility(arrays, 1);
  if (!isDeepStrictEqual(oldSchema.items, newSchema.items)) {
    if (schemaRecord(oldSchema.items) && schemaRecord(newSchema.items)) {
      findings.push(
        ...accountForFeasibility(
          walkSchemas(
            oldSchema.items,
            newSchema.items,
            direction,
            path + '/items',
            children,
          ),
          itemsReach,
          'The source cannot contain a nonempty array.',
        ),
      );
    } else {
      findings.push(
        compareSchemaAlternative(
          oldSchema.items ?? true,
          newSchema.items ?? true,
          direction,
          path + '/items',
          'payload-items-changed',
          'The constraints on array items changed.',
          itemsReach,
          children,
        ),
      );
    }
  }
  findings.push(
    ...cardinalityFindings(
      oldSchema,
      newSchema,
      path,
      'array',
      arrays,
      source,
      target,
    ),
  );
  const objects = canContainCollection(source, 'object')
    ? collectionPopulation(source, 'object', ancestors)
    : empty;
  if (
    !isDeepStrictEqual(oldSchema.required, newSchema.required) ||
    !isDeepStrictEqual(
      oldSchema.additionalProperties,
      newSchema.additionalProperties,
    ) ||
    !isDeepStrictEqual(oldSchema.properties, newSchema.properties) ||
    oldSchema.minProperties !== newSchema.minProperties ||
    oldSchema.maxProperties !== newSchema.maxProperties
  ) {
    findings.push(
      ...compareObject(
        oldSchema,
        newSchema,
        direction,
        path,
        ancestors,
        objects,
      ),
    );
  }
  if (
    hasUnsupportedConstraint(oldSchema) ||
    hasUnsupportedConstraint(newSchema)
  ) {
    for (const [index, result] of findings.entries()) {
      if (
        result.result === 'unknown' ||
        result.ruleId === 'payload-annotation-changed'
      )
        continue;
      findings[index] = finding(
        'unknown',
        result.path,
        'payload-constraint-unsupported',
        'An unsupported constraint can affect containment for this schema.',
      );
    }
  }
  findings.push(...compareKeywords(oldSchema, newSchema, path));
  return findings;
}

const schemaFormats = new Set([
  'application/vnd.aai.asyncapi+json;version=3.0.0',
  'application/vnd.aai.asyncapi+yaml;version=3.0.0',
]);

export const builtinPayloadAnalyzer: PayloadAnalyzer = {
  name: 'builtin',
  version: '1',
  analyze: ({ before, after, direction, schemaFormat }) => {
    if (schemaFormat !== undefined && !schemaFormats.has(schemaFormat)) {
      return [
        finding(
          'unknown',
          '',
          'payload-format-unsupported',
          `Unsupported schema format "${schemaFormat}".`,
        ),
      ];
    }
    return walkSchemas(before, after, direction);
  },
};
