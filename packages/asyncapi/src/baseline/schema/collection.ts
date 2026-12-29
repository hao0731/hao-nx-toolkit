import { range, rangeSubset, validCount } from './length';

type Schema = Record<string, unknown>;
type Uncertainty = 'feasible' | 'empty' | 'unknown';
export type Capacity = { known: number; possible: number };
export const collectionKeywords = [
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
] as const;

export function validCollectionConstraints(schema: Schema): boolean {
  return typeof schema.uniqueItems === 'boolean' ||
    schema.uniqueItems === undefined
    ? collectionKeywords.every(
        (key) => key === 'uniqueItems' || validCount(schema[key]),
      )
    : false;
}

export function additionalSchema(schema: Schema): unknown {
  return schema.additionalProperties === undefined ||
    schema.additionalProperties === true
    ? true
    : schema.additionalProperties;
}

export function objectProperties(schema: Schema): Schema {
  const properties = schema.properties;
  return properties &&
    typeof properties === 'object' &&
    !Array.isArray(properties)
    ? (properties as Schema)
    : {};
}

export function propertySchema(schema: Schema, name: string): unknown {
  const properties = objectProperties(schema);
  return Object.hasOwn(properties, name)
    ? properties[name]
    : additionalSchema(schema);
}

export function requiredNames(schema: Schema): string[] {
  return Array.isArray(schema.required) ? (schema.required as string[]) : [];
}

type Window = { min: number; max: number };
export interface Population {
  // All sizes in the known interval can be witnessed. Sizes outside the
  // possible interval are ruled out even when a child schema is unsupported.
  known: Window;
  possible: Window;
}

export function arrayPopulation(schema: Schema, items: Capacity): Population {
  const { min, max } = range(schema, 'minItems', 'maxItems');
  const capacity = (n: number) =>
    schema.uniqueItems === true || n === 0 ? n : Infinity;
  return {
    known: { min, max: Math.min(max, capacity(items.known)) },
    possible: { min, max: Math.min(max, capacity(items.possible)) },
  };
}

export function objectPopulation(
  schema: Schema,
  valueCapacity: (child: unknown) => Capacity,
  presence?: { name: string; present: boolean },
): Population {
  const { min, max } = range(schema, 'minProperties', 'maxProperties');
  const required = new Set(requiredNames(schema));
  if (presence?.present) required.add(presence.name);
  const names = new Set([
    ...Object.keys(objectProperties(schema)),
    ...required,
  ]);
  const extra = valueCapacity(additionalSchema(schema));
  let knownSlots = extra.known ? Infinity : 0;
  let possibleSlots = extra.possible ? Infinity : 0;
  let knownRequired = true;
  let possibleRequired = true;

  for (const name of names) {
    const slots =
      presence?.name === name && !presence.present
        ? { known: 0, possible: 0 }
        : valueCapacity(propertySchema(schema, name));
    if (slots.known > 0) knownSlots++;
    if (slots.possible > 0) possibleSlots++;
    if (required.has(name)) {
      knownRequired &&= slots.known > 0;
      possibleRequired &&= slots.possible > 0;
    }
  }
  return {
    known: {
      min: Math.max(min, required.size),
      max: knownRequired ? Math.min(max, knownSlots) : -1,
    },
    possible: {
      min: Math.max(min, required.size),
      max: possibleRequired ? Math.min(max, possibleSlots) : -1,
    },
  };
}

export function populationFeasibility(
  population: Population,
  atLeast = 0,
): Uncertainty {
  const { known, possible } = population;
  if (Math.max(atLeast, possible.min) > possible.max) return 'empty';
  if (Math.max(atLeast, known.min) > known.max) return 'unknown';
  return 'feasible';
}

export function populationFits(
  population: Population,
  target: Window,
): boolean | undefined {
  if (rangeSubset(population.possible, target)) return true;
  if (!rangeSubset(population.known, target)) return false;
  return undefined;
}
