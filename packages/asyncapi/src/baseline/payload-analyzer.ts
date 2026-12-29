import { schemaValuesEqual } from './schema/equality';
import { pointer } from './pointer';
import { effectiveSchemaFormat } from './formats/registry';
import { intersect, isSchemaAnnotation } from './schema/composition';
import { range } from './schema/length';
import {
  mayHaveIdentifierReferences,
  resolveIdentifierReferences,
  type OriginalSchemas,
} from './schema/identifier';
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
  permitsKind,
  scalarCardinality,
  scalarKinds,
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
  originalSchemas?: OriginalSchemas;
}

export interface PayloadFinding {
  result: PayloadCompatibility;
  path: string;
  ruleId: string;
  reason: string;
  coveredPaths: string[];
}

export interface AnalyzerIdentity {
  name: string;
  version: string;
  dialect?: string;
}

export interface PayloadAnalyzer extends AnalyzerIdentity {
  formatFor?: typeof effectiveSchemaFormat;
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
    (key) => !schemaValuesEqual(before[key], after[key]),
  );
  if (changed.length === 0) return [];
  const [source, target] =
    direction === 'send' ? [after, before] : [before, after];
  const valid = validValueConstraints(source) && validValueConstraints(target);
  return changed.map((key) => {
    // Keep the source's interacting restrictions and ask whether any of its
    // values violates this target keyword.
    const fits = valid
      ? valuesFit(source, { [key]: target[key] }, ancestors)
      : undefined;
    return finding(
      resultFor(fits),
      path + pointer(key),
      valueRule(key),
      key === 'type'
        ? `The ${direction} payload type changed from ${String(before.type)} to ${String(after.type)}.`
        : `The ${direction} payload constraint "${key}" changed.${fits === undefined ? '' : fits ? ' All source values satisfy this target constraint.' : ' Some source values violate this target constraint.'}`,
    );
  });
}

function valuesFit(
  source: Schema,
  target: Schema,
  ancestors: readonly Schema[],
): boolean | undefined {
  if (!scalarSubset(source, target)) return false;
  let fits: boolean | undefined = true;
  for (const kind of ['array', 'object'] as const) {
    if (
      !canContainCollection(source, kind) ||
      canContainCollection(target, kind)
    )
      continue;
    const possible = populationFeasibility(
      collectionPopulation(source, kind, ancestors),
    );
    if (possible === 'feasible') return false;
    if (possible === 'unknown') fits = undefined;
  }
  return fits;
}

export function compareSourceValue(
  source: unknown,
  keyword: 'enum' | 'type',
  member: unknown,
  target: unknown,
): PayloadCompatibility {
  const schema = schemaRecord(source);
  if (!schema) return 'unknown';
  const restriction = keyword === 'enum' ? [member] : member;
  return resultFor(
    valuesFit({ ...schema, [keyword]: restriction }, { [keyword]: target }, []),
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

const constraints = new Set([
  ...valueKeywords,
  ...collectionKeywords,
  'properties',
  'required',
  'additionalProperties',
  'items',
]);

type WorkLimit = { remaining: number };

const maxBranches = 24;
const maxSchemaDepth = 48;
const maxSchemaVisits = 512;

type Feasibility = 'feasible' | 'empty' | 'unknown';
const emptyCapacity: Capacity = { known: 0, possible: 0 };
const unknownCapacity: Capacity = { known: 0, possible: Infinity };

function collectionPopulation(
  schema: Schema,
  kind: 'object' | 'array',
  ancestors: readonly Schema[],
  presence?: { name: string; present: boolean },
  work: WorkLimit = { remaining: maxSchemaVisits },
): Population {
  const children = [...ancestors, schema];
  const capacity = (child: unknown) => schemaCapacity(child, children, work);
  return kind === 'object'
    ? objectPopulation(schema, capacity, presence)
    : arrayPopulation(schema, capacity(schema.items ?? true));
}

function schemaCapacity(
  value: unknown,
  ancestors: readonly Schema[],
  work: WorkLimit = { remaining: maxSchemaVisits },
): Capacity {
  if (value === false) return emptyCapacity;
  if (value === true) return { known: Infinity, possible: Infinity };
  const schema = schemaRecord(value);
  if (
    !schema ||
    ancestors.includes(schema) ||
    ancestors.length >= maxSchemaDepth ||
    --work.remaining < 0
  )
    return unknownCapacity;
  if (compositionKeywords.some((key) => schema[key] !== undefined)) {
    const alternatives = normalizeAlternatives(schema, ancestors, 'capacity');
    if (!alternatives) return unknownCapacity;
    const capacity = { ...emptyCapacity };
    for (const alternative of alternatives) {
      const child = schemaCapacity(alternative, [...ancestors, schema], work);
      // A union has at least as many values as its largest alternative.
      // Its alternatives may overlap, so their sum is only an upper bound.
      capacity.known = Math.max(capacity.known, child.known);
      capacity.possible += child.possible;
    }
    return capacity;
  }
  if (hasUnsupportedConstraint(schema)) return unknownCapacity;
  const count = scalarCardinality(schema);
  const capacity: Capacity = { known: count, possible: count };
  for (const kind of ['object', 'array'] as const) {
    if (!canContainCollection(schema, kind)) continue;
    const population = collectionPopulation(
      schema,
      kind,
      ancestors,
      undefined,
      work,
    );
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
  work: WorkLimit = { remaining: maxSchemaVisits },
): boolean {
  if (typeof value === 'boolean') return true;
  const schema = schemaRecord(value);
  if (
    !schema ||
    ancestors.includes(schema) ||
    hasUnsupportedConstraint(schema) ||
    ancestors.length >= maxSchemaDepth ||
    --work.remaining < 0
  )
    return false;
  const children = [...ancestors, schema];
  return (
    (schema.items === undefined ||
      supportedSchema(schema.items, children, work)) &&
    supportedSchema(additionalSchema(schema), children, work) &&
    Object.values(objectProperties(schema)).every((child) =>
      supportedSchema(child, children, work),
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
  work: WorkLimit,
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
        work,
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
  const duplicates =
    source.uniqueItems !== true && target.uniqueItems === true
      ? populationFeasibility(population, 2)
      : 'empty';
  return keys.flatMap((key) => {
    if (schemaValuesEqual(before[key], after[key])) return [];
    const fits =
      key === 'uniqueItems'
        ? duplicates === 'empty'
          ? true
          : duplicates === 'feasible'
            ? false
            : undefined
        : populationFits(
            population,
            range({ [key]: target[key] }, keys[0], keys[1]),
          );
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

const compositionKeywords = ['allOf', 'anyOf', 'oneOf'] as const;
function keywordReviewReason(
  key: string,
  before: unknown,
  after: unknown,
): string {
  if (
    compositionKeywords.some((keyword) => keyword === key) &&
    [before, after].some(
      (value) => Array.isArray(value) && value.length > maxBranches,
    )
  )
    return `The "${key}" composition exceeds the analysis limit of ${maxBranches} branches.`;

  switch (key) {
    case 'pattern':
      return 'Containment between regular expression pattern constraints could not be established.';
    case 'format':
      return 'Containment for format validators is outside the supported subset.';
    case 'not':
      return 'The effect of schema negation on containment could not be established.';
    case 'if':
    case 'then':
    case 'else':
      return `The effect of the conditional schema at "${key}" could not be established.`;
    case 'allOf':
      return 'The allOf intersection could not be resolved while preserving each branch’s restrictions.';
    case 'anyOf':
      return 'Containment of the anyOf union could not be resolved with the supported branch comparisons.';
    case 'oneOf':
      return 'Containment of oneOf requires supported branches with mutually exclusive required tags.';
    default:
      return `Schema keyword "${key}" is outside the supported subset.`;
  }
}

function onlyAnnotations(before: Schema, after: Schema, key: string) {
  return (
    (before[key] === undefined || isSchemaAnnotation(before, key)) &&
    (after[key] === undefined || isSchemaAnnotation(after, key))
  );
}

function compareKeywords(before: Schema, after: Schema, path: string) {
  const findings: PayloadFinding[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (constraints.has(key) || schemaValuesEqual(before[key], after[key]))
      continue;
    const annotation = onlyAnnotations(before, after, key);
    findings.push(
      finding(
        annotation ? 'compatible' : 'unknown',
        path + pointer(key),
        annotation
          ? 'payload-annotation-changed'
          : 'payload-keyword-unsupported',
        annotation
          ? `Schema annotation "${key}" changed.`
          : keywordReviewReason(key, before[key], after[key]),
      ),
    );
  }
  return findings;
}

export function compareRequiredProperty(
  source: unknown,
  name: string,
  ancestors: readonly Schema[] = [],
): PayloadCompatibility {
  const schema = schemaRecord(source);
  if (!schema) return 'unknown';
  if (
    !canContainCollection(schema, 'object') ||
    requiredNames(schema).includes(name)
  )
    return 'compatible';
  const omission = populationFeasibility(
    collectionPopulation(schema, 'object', ancestors, { name, present: false }),
  );
  return omission === 'feasible'
    ? 'incompatible'
    : omission === 'empty'
      ? 'compatible'
      : 'unknown';
}

function compareObject(
  before: Schema,
  after: Schema,
  direction: PayloadDirection,
  path: string,
  ancestors: readonly Schema[],
  population: Population,
  work: WorkLimit,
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

  if (!schemaValuesEqual(before.required, after.required)) {
    const omissions = requiredNames(target).map((name) =>
      compareRequiredProperty(source, name, ancestors),
    );
    const result = omissions.includes('incompatible')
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
    !schemaValuesEqual(before.additionalProperties, after.additionalProperties)
  ) {
    // Required names can consume all available slots while still receiving
    // the additional-property schema in both revisions.
    const declared = new Set([
      ...Object.keys(objectProperties(before)),
      ...Object.keys(objectProperties(after)),
    ]);
    const required = requiredNames(source);
    const requiredExtra = required.find((name) => !declared.has(name));
    let extra = requiredExtra ?? '';
    if (requiredExtra === undefined) {
      const occupied = new Set([...declared, ...required]);
      while (occupied.has(extra)) extra += '.';
    }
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
        work,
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
      if (schemaValuesEqual(previous, current)) continue;
      propertyFindings.push(
        ...accountForFeasibility(
          walkSchemas(previous, current, direction, at, children, work),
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
        work,
      ),
    );
  }

  if (
    propertyFindings.length === 0 &&
    (before.properties === undefined) !== (after.properties === undefined)
  ) {
    findings.push(
      finding(
        'compatible',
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
          'Source collection constraints may prevent a counterexample at this path.',
        );
  });
}

function hasUnsupportedConstraint(schema: Schema) {
  return (
    !validValueConstraints(schema) ||
    !validCollectionConstraints(schema) ||
    (schema.required !== undefined && !stringEnum(schema.required)) ||
    Object.keys(schema).some(
      (key) => !constraints.has(key) && !isSchemaAnnotation(schema, key),
    )
  );
}

function normalizeIntersection(
  schema: Schema,
  ancestors: readonly Schema[],
  work: WorkLimit,
): Schema | undefined {
  if (
    ancestors.length >= maxSchemaDepth ||
    ancestors.includes(schema) ||
    --work.remaining < 0
  )
    return undefined;
  const { allOf, ...plain } = schema;
  if (hasUnsupportedConstraint(plain)) return undefined;
  let combined = Object.fromEntries(
    Object.entries(plain).filter(([key]) => !isSchemaAnnotation(plain, key)),
  );
  if (allOf === undefined) return combined;
  if (!Array.isArray(allOf) || !allOf.length || allOf.length > maxBranches)
    return undefined;

  for (const branch of allOf) {
    const child = schemaRecord(branch);
    if (!child) return undefined;
    const normalized = normalizeIntersection(
      child,
      [...ancestors, schema],
      work,
    );
    if (!normalized) return undefined;
    const intersection = intersect(combined, normalized);
    if (!intersection) return undefined;
    combined = intersection;
  }
  return combined;
}

function normalizeAlternatives(
  schema: Schema,
  ancestors: readonly Schema[],
  purpose: 'containment' | 'capacity' = 'containment',
): Schema[] | undefined {
  const work = { remaining: maxSchemaVisits };
  const { anyOf, oneOf, ...parent } = schema;
  const base = normalizeIntersection(parent, ancestors, work);
  if (!base) return undefined;
  if (anyOf !== undefined && oneOf !== undefined) return undefined;
  const branches = anyOf ?? oneOf;
  if (branches === undefined) return [base];
  if (
    !Array.isArray(branches) ||
    !branches.length ||
    branches.length > maxBranches
  )
    return undefined;

  const alternatives: Schema[] = [];
  for (const branch of branches) {
    const child = schemaRecord(branch);
    if (!child) return undefined;
    const normalized = normalizeIntersection(
      child,
      [...ancestors, schema],
      work,
    );
    if (!normalized) return undefined;
    const alternative = intersect(base, normalized);
    if (!alternative) return undefined;
    alternatives.push(alternative);
  }
  if (
    oneOf !== undefined &&
    (alternatives.length < 2 ||
      alternatives.some((branch, index) =>
        alternatives
          .slice(0, index)
          .some(
            (other) =>
              !hasExclusiveTag(branch, other) &&
              !(purpose === 'capacity' && disjointScalarTypes(branch, other)),
          ),
      ))
  )
    return undefined;
  return alternatives;
}

// Capacity needs a lower bound on valid values. Pairwise disjoint scalar
// types let us count oneOf branches as a union for this purpose.
function disjointScalarTypes(left: Schema, right: Schema): boolean {
  return (
    [left, right].every(
      (schema) =>
        !permitsKind(schema, 'object') && !permitsKind(schema, 'array'),
    ) &&
    scalarKinds.every(
      (kind) => !permitsKind(left, kind) || !permitsKind(right, kind),
    )
  );
}

function tagValues(schema: unknown): unknown[] | undefined {
  const property = schemaRecord(schema);
  if (!property) return undefined;
  if (property.const !== undefined) return [property.const];
  return Array.isArray(property.enum) ? property.enum : undefined;
}

function hasExclusiveTag(left: Schema, right: Schema): boolean {
  const objectOnly = (schema: Schema) =>
    schemaValuesEqual(schema.type, ['object']) || schema.type === 'object';
  if (!objectOnly(left) || !objectOnly(right)) return false;
  const shared = requiredNames(left).filter((name) =>
    requiredNames(right).includes(name),
  );
  return shared.some((name) => {
    const a = tagValues(propertySchema(left, name));
    const b = tagValues(propertySchema(right, name));
    return !!a && !!b && !a.some((value) => b.includes(value));
  });
}

function provablyDisjoint(
  left: Schema,
  right: Schema,
  ancestors: readonly Schema[],
): boolean {
  if (hasExclusiveTag(left, right)) return true;
  const intersection = intersect(left, right);
  return (
    !!intersection && schemaFeasibility(intersection, ancestors) === 'empty'
  );
}

function partitionAlternatives(schemas: readonly Schema[]): readonly Schema[] {
  const parts = schemas.flatMap((schema) => {
    if (
      schema.const === undefined &&
      Array.isArray(schema.enum) &&
      schema.enum.length <= 24
    )
      return schema.enum.map((value) => ({ ...schema, const: value }));
    if (Array.isArray(schema.type) && schema.type.length <= 24)
      return schema.type.map((type) => ({ ...schema, type }));
    return [schema];
  });
  return parts.length <= 48 ? parts : schemas;
}

function alternativesSubset(
  source: readonly Schema[],
  target: readonly Schema[],
  ancestors: readonly Schema[],
  work: WorkLimit,
): PayloadCompatibility {
  let uncertain = false;
  for (const alternative of partitionAlternatives(source)) {
    const feasibility = schemaFeasibility(alternative, ancestors);
    if (feasibility === 'empty') continue;
    const candidates = target.filter(
      (candidate) => !provablyDisjoint(alternative, candidate, ancestors),
    );
    const results = candidates.map((candidate) =>
      resultOf(
        walkSchemas(alternative, candidate, 'receive', '', ancestors, work),
      ),
    );
    if (results.includes('compatible')) continue;
    // One negative comparison supplies a witness only when every other
    // alternative excludes all values of this source branch.
    if (
      feasibility === 'feasible' &&
      results.length <= 1 &&
      !results.includes('unknown')
    )
      return 'incompatible';
    uncertain = true;
  }
  return uncertain ? 'unknown' : 'compatible';
}

export function compareCompositionAlternatives(
  keyword: 'oneOf' | 'anyOf',
  source: unknown,
  target: unknown,
  includesBranch: (index: number) => boolean,
): PayloadCompatibility | undefined {
  const sourceSchema = schemaRecord(source);
  const targetSchema = schemaRecord(target);
  if (
    !Array.isArray(sourceSchema?.[keyword]) ||
    !Array.isArray(targetSchema?.[keyword])
  )
    return undefined;
  // Establish the full composition's semantics, including oneOf exclusivity,
  // before comparing only the source branches outside the override.
  const alternatives = normalizeAlternatives(sourceSchema, []);
  const accepted = normalizeAlternatives(targetSchema, []);
  if (!alternatives || !accepted) return undefined;
  return alternativesSubset(
    alternatives.filter((_, index) => includesBranch(index)),
    accepted,
    [],
    { remaining: maxSchemaVisits },
  );
}

function compareCompositions(
  before: Schema,
  after: Schema,
  direction: PayloadDirection,
  path: string,
  ancestors: readonly Schema[],
  work: WorkLimit,
): PayloadFinding[] | undefined {
  const present = compositionKeywords.filter(
    (key) => before[key] !== undefined || after[key] !== undefined,
  );
  if (!present.length) return undefined;
  const changed = [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].filter(
    (key) =>
      !schemaValuesEqual(before[key], after[key]) &&
      !onlyAnnotations(before, after, key),
  );
  if (!changed.length) return undefined;
  const keyword = present.find((key) => changed.includes(key)) ?? present[0];
  const previous = normalizeAlternatives(before, ancestors);
  const current = normalizeAlternatives(after, ancestors);
  if (
    !previous ||
    !current ||
    ![...previous, ...current].every((schema) =>
      supportedSchema(schema, ancestors),
    )
  )
    return undefined;
  const [source, target] =
    direction === 'send' ? [current, previous] : [previous, current];
  const result = alternativesSubset(source, target, ancestors, work);
  const verdict = finding(
    result,
    path + pointer(keyword),
    'payload-composition-changed',
    result === 'unknown'
      ? `Containment of the values admitted by "${keyword}" could not be established.`
      : `The "${keyword}" composition changed.`,
  );
  if (result !== 'unknown')
    verdict.coveredPaths = changed.map((key) => path + pointer(key));
  return [
    verdict,
    ...compareKeywords(before, after, path).filter(
      ({ ruleId }) => ruleId === 'payload-annotation-changed',
    ),
  ];
}

function walkSchemas(
  before: unknown,
  after: unknown,
  direction: PayloadDirection,
  path = '',
  ancestors: readonly Schema[] = [],
  work: WorkLimit = { remaining: maxSchemaVisits },
): PayloadFinding[] {
  if (schemaValuesEqual(before, after)) return [];
  if (ancestors.length >= maxSchemaDepth || --work.remaining < 0)
    return [
      finding(
        'unknown',
        path,
        'payload-analysis-limit',
        'Schema analysis reached its analysis limit at this path.',
      ),
    ];
  const oldSchema = schemaRecord(before);
  const newSchema = schemaRecord(after);
  if (!oldSchema || !newSchema)
    return [
      finding(
        'unknown',
        path,
        'payload-schema-unsupported',
        'Expected a supported Schema Object.',
      ),
    ];
  if (ancestors.includes(oldSchema) || ancestors.includes(newSchema))
    return [
      finding(
        'unknown',
        path,
        'payload-schema-recursive',
        'A recursive reference prevents proving containment at this schema path.',
      ),
    ];

  const composition = compareCompositions(
    oldSchema,
    newSchema,
    direction,
    path,
    ancestors,
    work,
  );
  if (composition) return composition;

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
  if (!schemaValuesEqual(oldSchema.items, newSchema.items)) {
    if (schemaRecord(oldSchema.items) && schemaRecord(newSchema.items)) {
      findings.push(
        ...accountForFeasibility(
          walkSchemas(
            oldSchema.items,
            newSchema.items,
            direction,
            path + '/items',
            children,
            work,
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
          work,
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
    !schemaValuesEqual(oldSchema.required, newSchema.required) ||
    !schemaValuesEqual(
      oldSchema.additionalProperties,
      newSchema.additionalProperties,
    ) ||
    !schemaValuesEqual(oldSchema.properties, newSchema.properties) ||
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
        work,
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

export const builtinPayloadAnalyzer: PayloadAnalyzer = {
  name: 'builtin',
  version: '1',
  formatFor: effectiveSchemaFormat,
  analyze: ({ before, after, direction, schemaFormat, originalSchemas }) => {
    const { dialect } = effectiveSchemaFormat(schemaFormat);
    if (!dialect) {
      return [
        finding(
          'unknown',
          '',
          'payload-format-unsupported',
          `Unsupported schema format "${schemaFormat}".`,
        ),
      ];
    }
    if (
      (originalSchemas?.documents ||
        !schemaValuesEqual(before, after) ||
        (originalSchemas &&
          !schemaValuesEqual(originalSchemas.before, originalSchemas.after))) &&
      mayHaveIdentifierReferences(before, after, originalSchemas)
    ) {
      if (dialect === 'json-schema-draft-07') {
        const previous = resolveIdentifierReferences(
          originalSchemas?.before ?? before,
        );
        const current = resolveIdentifierReferences(
          originalSchemas?.after ?? after,
        );
        if (previous && current)
          return walkSchemas(previous, current, direction);
      }
      return [
        finding(
          'unknown',
          '',
          'payload-constraint-unsupported',
          'The effective reference targets under a schema identifier could not be established.',
        ),
      ];
    }
    return walkSchemas(before, after, direction);
  },
};
