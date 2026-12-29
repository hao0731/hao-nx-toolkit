import { schemaValuesEqual } from './equality';
import {
  additionalSchema,
  objectProperties,
  propertySchema,
} from './collection';
import { validValueConstraints } from './scalar';
import { isIdentifierMetadata } from './identifier';

type Schema = Record<string, unknown>;
type IntersectionWork = { remaining: number };

const schemaAnnotations = new Set([
  '$comment',
  'title',
  'description',
  'default',
  'examples',
  'externalDocs',
  'deprecated',
  'x-parser-schema-id',
]);

export function isSchemaAnnotation(schema: Schema, key: string): boolean {
  return schemaAnnotations.has(key) || isIdentifierMetadata(schema, key);
}

const lowerBounds = new Set([
  'minimum',
  'exclusiveMinimum',
  'minLength',
  'minItems',
  'minProperties',
]);
const upperBounds = new Set([
  'maximum',
  'exclusiveMaximum',
  'maxLength',
  'maxItems',
  'maxProperties',
]);

function intersectTypes(left: unknown, right: unknown): string[] {
  const first = Array.isArray(left) ? left : [left];
  const second = Array.isArray(right) ? right : [right];
  const admits = (types: unknown[], type: string) =>
    types.includes(type) || (type === 'integer' && types.includes('number'));
  return [
    'object',
    'array',
    'null',
    'boolean',
    'string',
    'number',
    'integer',
  ].filter((type) => admits(first, type) && admits(second, type));
}

function isSchema(value: unknown): value is Schema {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function intersectChild(
  left: unknown,
  right: unknown,
  work: IntersectionWork,
  depth: number,
): unknown {
  if (left === false || right === false) return false;
  if (left === undefined || left === true) return right ?? true;
  if (right === undefined || right === true) return left;
  return isSchema(left) && isSchema(right)
    ? intersect(left, right, work, depth)
    : undefined;
}

/** Intersect property schemas using each branch's own additional properties. */
export function intersect(
  left: Schema,
  right: Schema,
  work: IntersectionWork = { remaining: 512 },
  depth = 0,
): Schema | undefined {
  if (
    depth >= 48 ||
    --work.remaining < 0 ||
    !validValueConstraints(left) ||
    !validValueConstraints(right)
  )
    return undefined;

  const scoped = new Set(['properties', 'additionalProperties', 'items']);
  const intersection = Object.fromEntries(
    Object.entries(left).filter(
      ([key]) => !isSchemaAnnotation(left, key) && !scoped.has(key),
    ),
  );
  for (const [key, next] of Object.entries(right)) {
    if (isSchemaAnnotation(right, key) || scoped.has(key)) continue;
    if (key === '__proto__') return undefined;
    const previous = Object.hasOwn(intersection, key)
      ? intersection[key]
      : undefined;
    if (previous === undefined) intersection[key] = next;
    else if (schemaValuesEqual(previous, next)) continue;
    else if (key === 'type') {
      const types = intersectTypes(previous, next);
      if (types.length === 0) return { enum: [] };
      intersection.type = types;
    } else if (key === 'const') return { enum: [] };
    else if (key === 'enum' && Array.isArray(previous) && Array.isArray(next))
      intersection.enum = previous.filter((value) => next.includes(value));
    else if (
      key === 'required' &&
      Array.isArray(previous) &&
      Array.isArray(next)
    )
      intersection.required = [...new Set([...previous, ...next])];
    else if (key === 'uniqueItems')
      intersection.uniqueItems = previous === true || next === true;
    else if (
      typeof previous === 'number' &&
      typeof next === 'number' &&
      lowerBounds.has(key)
    )
      intersection[key] = Math.max(previous, next);
    else if (
      typeof previous === 'number' &&
      typeof next === 'number' &&
      upperBounds.has(key)
    )
      intersection[key] = Math.min(previous, next);
    else return undefined;
  }

  if (left.properties !== undefined || right.properties !== undefined) {
    if (
      (left.properties !== undefined && !isSchema(left.properties)) ||
      (right.properties !== undefined && !isSchema(right.properties))
    )
      return undefined;
    const names = new Set([
      ...Object.keys(objectProperties(left)),
      ...Object.keys(objectProperties(right)),
    ]);
    const properties: [string, unknown][] = [];
    for (const name of names) {
      const merged = intersectChild(
        propertySchema(left, name),
        propertySchema(right, name),
        work,
        depth + 1,
      );
      if (merged === undefined) return undefined;
      properties.push([name, merged]);
    }
    intersection.properties = Object.fromEntries(properties);
  }
  if (
    left.additionalProperties !== undefined ||
    right.additionalProperties !== undefined
  ) {
    const merged = intersectChild(
      additionalSchema(left),
      additionalSchema(right),
      work,
      depth + 1,
    );
    if (merged === undefined) return undefined;
    intersection.additionalProperties = merged;
  }
  if (left.items !== undefined || right.items !== undefined) {
    const merged = intersectChild(left.items, right.items, work, depth + 1);
    if (merged === undefined) return undefined;
    intersection.items = merged;
  }
  return intersection;
}
