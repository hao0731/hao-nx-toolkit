import { isDeepStrictEqual } from 'node:util';
import { pointer } from './pointer';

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

const jsonTypes = new Set<unknown>([
  'array',
  'boolean',
  'integer',
  'null',
  'number',
  'object',
  'string',
]);

function stringEnum(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  );
}

function allowedEnumValues(schema: Schema): string[] | undefined {
  if (!stringEnum(schema.enum)) return undefined;
  return schema.type === undefined || schema.type === 'string'
    ? schema.enum
    : [];
}

function compareValues(
  before: Schema,
  after: Schema,
  direction: PayloadDirection,
  path: string,
): PayloadFinding[] {
  const [source, target] =
    direction === 'send' ? [after, before] : [before, after];
  const supported = [before, after].every(
    ({ type, enum: values }) =>
      (type === undefined || jsonTypes.has(type)) &&
      (values === undefined || stringEnum(values)),
  );
  const sourceValues = allowedEnumValues(source);
  const typeFits =
    target.type === undefined ||
    target.type === source.type ||
    (source.type === 'integer' && target.type === 'number') ||
    (sourceValues !== undefined &&
      (sourceValues.length === 0 || target.type === 'string'));
  const targetValues = target.enum;
  const enumFits =
    !stringEnum(targetValues) ||
    (sourceValues !== undefined &&
      sourceValues.every((value) => targetValues.includes(value)));
  const findings: PayloadFinding[] = [];
  if (!isDeepStrictEqual(before.type, after.type)) {
    findings.push(
      finding(
        !supported ? 'unknown' : typeFits ? 'compatible' : 'incompatible',
        path + '/type',
        'payload-type-changed',
        `The ${direction} payload type changed from ${String(before.type)} to ${String(after.type)}.`,
      ),
    );
  }
  if (!isDeepStrictEqual(before.enum, after.enum)) {
    findings.push(
      finding(
        !supported ? 'unknown' : enumFits ? 'compatible' : 'incompatible',
        path + '/enum',
        'payload-enum-changed',
        enumFits
          ? 'Source enum values are accepted by the target.'
          : 'The source allows enum values the target rejects.',
      ),
    );
  }
  return findings;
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
  'type',
  'enum',
  'properties',
  'required',
  'additionalProperties',
  'items',
]);

function supportedSchema(
  value: unknown,
  ancestors: readonly unknown[] = [],
): boolean {
  const schema = schemaRecord(value);
  if (!schema || ancestors.includes(schema)) return false;
  const next = [...ancestors, schema];
  return (
    Object.keys(schema).every(
      (key) => annotations.has(key) || constraints.has(key),
    ) &&
    (schema.type === undefined || jsonTypes.has(schema.type)) &&
    (schema.enum === undefined || stringEnum(schema.enum)) &&
    (schema.required === undefined || stringEnum(schema.required)) &&
    (schema.additionalProperties === undefined ||
      typeof schema.additionalProperties === 'boolean') &&
    (schema.items === undefined || supportedSchema(schema.items, next)) &&
    (schema.properties === undefined ||
      (schemaRecord(schema.properties) !== undefined &&
        Object.values(schemaRecord(schema.properties) ?? {}).every((property) =>
          supportedSchema(property, next),
        )))
  );
}

type Feasibility = 'feasible' | 'empty' | 'unknown';

// An array can always be empty within the supported subset, and object-only
// constraints leave non-object values available when no type is specified.
function schemaFeasibility(
  schema: Schema,
  ancestors: readonly Schema[] = [],
): Feasibility {
  if (hasUnsupportedConstraint(schema)) return 'unknown';
  const enumValues = allowedEnumValues(schema);
  if (enumValues !== undefined)
    return enumValues.length === 0 ? 'empty' : 'feasible';
  return schema.type === 'object'
    ? objectFeasibility(schema, ancestors)
    : 'feasible';
}

function objectFeasibility(
  schema: Schema,
  ancestors: readonly Schema[] = [],
): Feasibility {
  if (ancestors.includes(schema) || hasUnsupportedConstraint(schema))
    return 'unknown';
  if (schema.required === undefined) return 'feasible';
  if (!stringEnum(schema.required)) return 'unknown';
  if (schema.required.length === 0) return 'feasible';

  const properties = schemaRecord(schema.properties);
  if (schema.properties !== undefined && properties === undefined)
    return 'unknown';

  const next = [...ancestors, schema];
  let feasibility: Feasibility = 'feasible';
  for (const name of schema.required) {
    if (!properties || !Object.hasOwn(properties, name)) {
      if (schema.additionalProperties === false) return 'empty';
      if (
        schema.additionalProperties !== undefined &&
        schema.additionalProperties !== true
      )
        feasibility = 'unknown';
      continue;
    }
    const child = schemaRecord(properties[name]);
    const childFeasibility = child ? schemaFeasibility(child, next) : 'unknown';
    if (childFeasibility === 'empty') return 'empty';
    if (childFeasibility === 'unknown') feasibility = 'unknown';
  }
  return feasibility;
}

function unconstrained(schema: Schema | undefined): boolean {
  return (
    schema !== undefined &&
    Object.entries(schema).every(([key, value]) => {
      switch (key) {
        case 'required':
          return Array.isArray(value) && value.length === 0;
        case 'additionalProperties':
          return value === true;
        case 'properties': {
          const properties = schemaRecord(value);
          return (
            properties !== undefined &&
            Object.values(properties).every((property) =>
              unconstrained(schemaRecord(property)),
            )
          );
        }
        case 'items':
          return unconstrained(schemaRecord(value));
        default:
          return annotations.has(key);
      }
    })
  );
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
  ancestors: readonly unknown[],
): PayloadFinding[] {
  const [source, target] =
    direction === 'send' ? [after, before] : [before, after];
  const properties = (schema: Schema) => schemaRecord(schema.properties) ?? {};
  const required = (schema: Schema) =>
    Array.isArray(schema.required) ? (schema.required as string[]) : [];
  const names = new Set([
    ...Object.keys(properties(before)),
    ...Object.keys(properties(after)),
  ]);
  const findings: PayloadFinding[] = [];
  if (!isDeepStrictEqual(before.required, after.required)) {
    const missing = required(target).filter(
      (name) => !required(source).includes(name),
    );
    findings.push(
      finding(
        [before, after].some(
          ({ required }) => required !== undefined && !stringEnum(required),
        )
          ? 'unknown'
          : missing.length
            ? 'incompatible'
            : 'compatible',
        path + '/required',
        'payload-required-changed',
        missing.length
          ? `The target requires properties the source may omit: ${missing.join(', ')}.`
          : 'Source objects satisfy the target required properties.',
      ),
    );
  }
  if (before.additionalProperties !== after.additionalProperties) {
    const supported = [before, after].every(
      ({ additionalProperties }) =>
        additionalProperties === undefined ||
        typeof additionalProperties === 'boolean',
    );
    findings.push(
      finding(
        !supported
          ? 'unknown'
          : target.additionalProperties === false &&
              source.additionalProperties !== false
            ? 'incompatible'
            : 'compatible',
        path + '/additionalProperties',
        'payload-additional-properties-changed',
        'The allowed set of additional properties changed.',
      ),
    );
  }

  const propertyFindings: PayloadFinding[] = [];
  for (const name of names) {
    const at = path + '/properties' + pointer(name);
    const sourceHas = Object.hasOwn(properties(source), name);
    const targetHas = Object.hasOwn(properties(target), name);
    if (sourceHas && targetHas) {
      propertyFindings.push(
        ...walkSchemas(
          properties(before)[name],
          properties(after)[name],
          direction,
          at,
          ancestors,
        ),
      );
    } else {
      const hasSchemaAdditional = [source, target].some(
        ({ additionalProperties }) =>
          additionalProperties !== undefined &&
          typeof additionalProperties !== 'boolean',
      );
      // An undeclared property accepts any value in an open object and is
      // forbidden in a closed object. A declared property whose schema
      // permits no values is also forbidden.
      const changedProperty = schemaRecord(
        sourceHas ? properties(source)[name] : properties(target)[name],
      );
      const supported =
        !hasSchemaAdditional &&
        changedProperty !== undefined &&
        supportedSchema(changedProperty);
      const compatible =
        supported &&
        (sourceHas
          ? target.additionalProperties !== false ||
            schemaFeasibility(changedProperty) === 'empty'
          : source.additionalProperties === false ||
            unconstrained(changedProperty));
      propertyFindings.push(
        finding(
          !supported ? 'unknown' : compatible ? 'compatible' : 'incompatible',
          at,
          'payload-property-changed',
          compatible
            ? `The target accepts values for property "${name}" permitted by the source.`
            : `The source permits values for property "${name}" the target may reject.`,
        ),
      );
    }
  }
  if ((before.properties === undefined) !== (after.properties === undefined)) {
    const container = path + '/properties';
    const properties = schemaRecord(before.properties ?? after.properties);
    if (
      !properties ||
      propertyFindings.some(({ result }) => result === 'unknown')
    ) {
      findings.push(
        finding(
          'unknown',
          container,
          'payload-properties-unsupported',
          'The properties map contains unsupported schema constraints.',
        ),
      );
    } else {
      const breaks = propertyFindings.filter(
        ({ result }) => result === 'incompatible',
      );
      findings.push(
        finding(
          breaks.length ? 'incompatible' : 'compatible',
          container,
          'payload-properties-changed',
          breaks.length
            ? breaks.map(({ reason }) => reason).join(' ')
            : 'The target accepts property values permitted by the source.',
        ),
      );
    }
  } else {
    findings.push(...propertyFindings);
  }
  return findings;
}

function applicableTo(
  findings: PayloadFinding[],
  source: Schema,
  kind: 'array' | 'object',
  feasibility: Feasibility = 'feasible',
) {
  const applicable =
    (source.type === undefined || source.type === kind) &&
    !stringEnum(source.enum);
  return accountForFeasibility(
    findings,
    applicable ? feasibility : 'empty',
    `The source does not permit ${kind} values.`,
  );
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
    (schema.type !== undefined && !jsonTypes.has(schema.type)) ||
    (schema.enum !== undefined && !stringEnum(schema.enum)) ||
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
  ancestors: readonly unknown[] = [],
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

  const findings = compareValues(oldSchema, newSchema, direction, path);
  const nextAncestors = [...ancestors, oldSchema, newSchema];
  const itemFindings: PayloadFinding[] = [];
  if (oldSchema.items !== undefined && newSchema.items !== undefined) {
    itemFindings.push(
      ...walkSchemas(
        oldSchema.items,
        newSchema.items,
        direction,
        path + '/items',
        nextAncestors,
      ),
    );
  } else if (oldSchema.items !== newSchema.items) {
    const target = direction === 'send' ? oldSchema.items : newSchema.items;
    const changed = oldSchema.items ?? newSchema.items;
    itemFindings.push(
      finding(
        !supportedSchema(changed)
          ? 'unknown'
          : target === undefined || unconstrained(schemaRecord(target))
            ? 'compatible'
            : 'incompatible',
        path + '/items',
        'payload-items-changed',
        'The constraints on array items changed.',
      ),
    );
  }
  const source = direction === 'send' ? newSchema : oldSchema;
  findings.push(...applicableTo(itemFindings, source, 'array'));
  const sourceObjects =
    source.type === undefined || source.type === 'object'
      ? objectFeasibility(source)
      : 'empty';
  findings.push(
    ...applicableTo(
      compareObject(oldSchema, newSchema, direction, path, nextAncestors),
      source,
      'object',
      sourceObjects,
    ),
  );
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
  return source.type === 'object'
    ? accountForFeasibility(
        findings,
        sourceObjects,
        'The source does not permit any values.',
      )
    : findings;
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
