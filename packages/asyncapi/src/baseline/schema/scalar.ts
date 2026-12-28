import { range, rangeSubset, stringKeywords, validCount } from './length';
import {
  numericCardinality,
  numericContains,
  numericHasValue,
  numericKeywords,
  numericSet,
  numericSubset,
  validNumericConstraints,
} from './numeric';

type Schema = Record<string, unknown>;
type Scalar = string | number | boolean | null;
export const scalarKinds = [
  'null',
  'boolean',
  'string',
  'integer',
  'fractional',
] as const;
type ScalarKind = (typeof scalarKinds)[number];
export type ValueKind = ScalarKind | 'array' | 'object';
const jsonTypes = new Set<unknown>([
  'null',
  'boolean',
  'string',
  'integer',
  'number',
  'array',
  'object',
]);

function isScalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

export function validValueConstraints(schema: Schema): boolean {
  return (
    (schema.type === undefined ||
      (Array.isArray(schema.type)
        ? schema.type.length > 0 &&
          schema.type.every((value) => jsonTypes.has(value))
        : jsonTypes.has(schema.type))) &&
    (schema.enum === undefined ||
      (Array.isArray(schema.enum) && schema.enum.every(isScalar))) &&
    (schema.const === undefined || isScalar(schema.const)) &&
    stringKeywords.every((key) => validCount(schema[key])) &&
    validNumericConstraints(schema)
  );
}

function kindOf(value: Scalar): ScalarKind {
  if (value === null) return 'null';
  if (typeof value === 'number')
    return Number.isInteger(value) ? 'integer' : 'fractional';
  return typeof value === 'string' ? 'string' : 'boolean';
}

export function permitsKind(schema: Schema, kind: ValueKind): boolean {
  const types: unknown[] = Array.isArray(schema.type)
    ? schema.type
    : [schema.type];
  return (
    schema.type === undefined ||
    types.includes(kind === 'fractional' ? 'number' : kind) ||
    (kind === 'integer' && types.includes('number'))
  );
}

function finiteValues(schema: Schema): Scalar[] | undefined {
  if (schema.const !== undefined && isScalar(schema.const))
    return !Array.isArray(schema.enum) || schema.enum.includes(schema.const)
      ? [schema.const]
      : [];
  if (Array.isArray(schema.enum) && schema.enum.every(isScalar))
    return [...new Set(schema.enum)];
  return undefined;
}

export function canContainCollection(
  schema: Schema,
  kind: 'object' | 'array',
): boolean {
  return permitsKind(schema, kind) && finiteValues(schema) === undefined;
}

function satisfiesScalarConstraints(schema: Schema, value: Scalar): boolean {
  const kind = kindOf(value);
  if (!permitsKind(schema, kind)) return false;
  if (typeof value === 'number')
    return numericContains(
      numericSet(schema, Number.isInteger(value) ? 'integer' : 'fractional'),
      value,
    );
  if (typeof value === 'string') {
    const { min, max } = range(schema, 'minLength', 'maxLength');
    const length = Array.from(value).length;
    return min <= length && length <= max;
  }
  return true;
}

function admitsScalar(schema: Schema, value: Scalar): boolean {
  const finite = finiteValues(schema);
  return (
    (finite === undefined || finite.includes(value)) &&
    satisfiesScalarConstraints(schema, value)
  );
}

// The result is exact for finite sets of bounded size. Infinity means there
// are more values than a finite target list could contain.
function cardinality(schema: Schema, kind: ScalarKind): number {
  if (!permitsKind(schema, kind)) return 0;
  const finite = finiteValues(schema);
  if (finite)
    return finite.filter(
      (value) =>
        kindOf(value) === kind && satisfiesScalarConstraints(schema, value),
    ).length;
  switch (kind) {
    case 'null':
      return 1;
    case 'boolean':
      return 2;
    case 'string': {
      const { min, max } = range(schema, 'minLength', 'maxLength');
      if (min > max) return 0;
      // At three code points, ASCII alone is a small subset. The full
      // alphabet already exceeds the largest supported collection size.
      if (max >= 3) return Infinity;
      const alphabet = 0x110000;
      const count =
        (min === 0 ? 1 : 0) +
        (min <= 1 && max >= 1 ? alphabet : 0) +
        (max === 2 ? alphabet ** 2 - 1024 ** 2 : 0);
      return count;
    }
    default:
      return numericCardinality(numericSet(schema, kind));
  }
}

export function scalarHasValue(schema: Schema, kind?: ScalarKind): boolean {
  const kinds = kind === undefined ? scalarKinds : [kind];
  return kinds.some((candidate) => {
    if (!permitsKind(schema, candidate)) return false;
    if (candidate === 'integer' || candidate === 'fractional') {
      const values = finiteValues(schema);
      return values
        ? cardinality(schema, candidate) > 0
        : numericHasValue(numericSet(schema, candidate));
    }
    return cardinality(schema, candidate) > 0;
  });
}

export function scalarCardinality(schema: Schema): number {
  return scalarKinds.reduce(
    (count, kind) => count + cardinality(schema, kind),
    0,
  );
}

export function scalarSubset(source: Schema, target: Schema): boolean {
  const sourceValues = finiteValues(source);
  if (sourceValues)
    return sourceValues.every(
      (value) =>
        !satisfiesScalarConstraints(source, value) ||
        admitsScalar(target, value),
    );
  const targetValues = finiteValues(target);
  if (targetValues) {
    for (const kind of scalarKinds) {
      const count = cardinality(source, kind);
      const shared = targetValues.filter(
        (value) =>
          kindOf(value) === kind &&
          satisfiesScalarConstraints(source, value) &&
          satisfiesScalarConstraints(target, value),
      ).length;
      if (shared !== count) return false;
    }
    return true;
  }
  return scalarKinds.every((kind) => {
    if (!scalarHasValue(source, kind)) return true;
    if (!permitsKind(target, kind)) return false;
    switch (kind) {
      case 'integer':
      case 'fractional':
        return numericSubset(
          numericSet(source, kind),
          numericSet(target, kind),
        );
      case 'string':
        return rangeSubset(
          range(source, 'minLength', 'maxLength'),
          range(target, 'minLength', 'maxLength'),
        );
      default:
        return true;
    }
  });
}

export const valueKeywords = [
  'type',
  'enum',
  'const',
  ...stringKeywords,
  ...numericKeywords,
] as const;

export function valueRule(keyword: (typeof valueKeywords)[number]): string {
  if (numericKeywords.some((key) => key === keyword))
    return 'payload-numeric-constraint-changed';
  if (stringKeywords.some((key) => key === keyword))
    return 'payload-string-constraint-changed';
  return `payload-${keyword}-changed`;
}
