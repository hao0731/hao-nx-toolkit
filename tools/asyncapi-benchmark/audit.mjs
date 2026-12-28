import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { npmInvocation } from './npm.mjs';

const validatorVersion = '8.17.1';
const sampleBudget = 512;

export async function withReplayValidator(action) {
  const root = await mkdtemp(join(tmpdir(), 'asyncapi-replay-'));
  try {
    const manifest = join(root, 'package.json');
    await writeFile(
      manifest,
      JSON.stringify({
        private: true,
        dependencies: { ajv: validatorVersion },
      }),
    );
    const install = npmInvocation([
      'install',
      '--no-audit',
      '--no-fund',
      '--prefer-offline',
    ]);
    await promisify(execFile)(...install, {
      cwd: root,
      timeout: 120_000,
    });
    return await action(createRequire(manifest)('ajv'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function validators(Ajv, source, target) {
  // Assertions are evaluated without coercion, defaults, or mutating failed values.
  const ajv = new Ajv({
    strict: false,
    allErrors: true,
    validateFormats: false,
  });
  return [ajv.compile(source), ajv.compile(target)];
}

export function replay(Ajv, { source, target, example }) {
  const [validateSource, validateTarget] = validators(Ajv, source, target);
  const sourceValid = validateSource(example);
  const targetValid = validateTarget(example);
  return {
    sourceValid,
    targetValid,
    disprovesCompatibility: sourceValid && !targetValid,
    sourceErrors: validateSource.errors,
    targetErrors: validateTarget.errors,
  };
}

const asSchema = (value) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const uniq = (values) => [
  ...new Map(values.map((value) => [JSON.stringify(value), value])).values(),
];
const universal = [
  null,
  false,
  true,
  0,
  1,
  -1,
  3,
  0.5,
  '',
  'a',
  'other',
  [],
  {},
  { extra: true },
];
const generators = (schemas) =>
  schemas
    .flatMap((schema) => [
      ...(schema.allOf ?? []),
      ...(schema.anyOf ?? []),
      ...(schema.oneOf ?? []),
    ])
    .map(asSchema);

function around(value) {
  return Number.isFinite(value)
    ? [value, value - 1, value + 1, value - 0.01, value + 0.01]
    : [];
}

function lengths(schemas, keys, max) {
  return uniq([
    0,
    1,
    2,
    ...schemas.flatMap((schema) => keys.flatMap((key) => around(schema[key]))),
  ]).filter((value) => Number.isInteger(value) && value >= 0 && value <= max);
}

function objectExamples(schemas, depth) {
  const keys = [
    ...new Set(
      schemas.flatMap((schema) => Object.keys(schema.properties ?? {})),
    ),
  ];
  const values = (key) =>
    candidates(
      schemas.flatMap((schema) => [
        schema.properties?.[key],
        schema.additionalProperties,
      ]),
      depth - 1,
    );
  const assignments = keys.map((key) => [key, values(key)]);
  const stems = [
    ...schemas.flatMap(({ required }) => (required ? [required] : [])),
    [],
    keys,
  ];
  const examples = [];
  for (const stem of stems) {
    const fixed = Object.fromEntries(stem.map((key) => [key, values(key)[0]]));
    examples.push(fixed);
    for (const [key, possible] of assignments) {
      for (const value of possible.slice(0, 36))
        examples.push({ ...fixed, [key]: value });
    }
    for (const length of lengths(
      schemas,
      ['minProperties', 'maxProperties'],
      16,
    )) {
      const extras = Array.from({ length }, (_, index) => [
        'extra' + index,
        index,
      ]);
      examples.push({ ...fixed, ...Object.fromEntries(extras) });
    }
  }
  return examples;
}

function arrayExamples(schemas, depth) {
  const elements = candidates(
    schemas.map(({ items }) => items),
    depth - 1,
  ).slice(0, 36);
  return lengths(schemas, ['minItems', 'maxItems'], 24).flatMap((length) => [
    Array.from({ length }, (_, index) => index),
    ...elements.map((value) => Array.from({ length }, () => value)),
  ]);
}

function candidates(inputs, depth = 4) {
  const schemas = inputs.map(asSchema);
  const branches = depth > 0 ? generators(schemas) : [];
  const schemasAndBranches = [...schemas, ...branches];
  const values = schemasAndBranches.flatMap((schema) => [
    ...(Object.hasOwn(schema, 'const') ? [schema.const] : []),
    ...(schema.enum ?? []),
    ...['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'].flatMap(
      (key) => around(schema[key]),
    ),
    ...(schema.multipleOf
      ? [schema.multipleOf, schema.multipleOf * 2, schema.multipleOf / 2]
      : []),
  ]);
  values.push(
    ...lengths(schemasAndBranches, ['minLength', 'maxLength'], 256).map(
      (length) => 'a'.repeat(length),
    ),
  );
  const objectSchemas = schemasAndBranches.filter(
    (schema) =>
      schema.type === 'object' ||
      schema.properties ||
      (Array.isArray(schema.type) && schema.type.includes('object')),
  );
  const arraySchemas = schemasAndBranches.filter(
    (schema) =>
      schema.type === 'array' ||
      schema.items ||
      (Array.isArray(schema.type) && schema.type.includes('array')),
  );
  if (depth > 0 && objectSchemas.length)
    values.push(...objectExamples(objectSchemas, depth));
  if (depth > 0 && arraySchemas.length)
    values.push(...arrayExamples(arraySchemas, depth));
  return uniq([...values, ...universal]).slice(0, sampleBudget);
}

function unsupportedValidation(schema) {
  if (!schema || typeof schema !== 'object') return false;
  if (Array.isArray(schema)) return schema.some(unsupportedValidation);
  // Standalone payloads in the supported audit subset contain no dialect extension
  // or dynamic references. Ajv formats are disabled and treated as out of scope.
  if (Object.hasOwn(schema, 'format') || Object.hasOwn(schema, '$ref'))
    return true;
  return Object.entries(schema).some(([key, value]) =>
    ['properties', 'patternProperties', 'definitions', '$defs'].includes(key)
      ? Object.values(value).some(unsupportedValidation)
      : [
          'additionalProperties',
          'items',
          'allOf',
          'anyOf',
          'oneOf',
          'not',
          'if',
          'then',
          'else',
          'contains',
          'propertyNames',
        ].includes(key) && unsupportedValidation(value),
  );
}

export function auditClaims(Ajv, rows, payloads) {
  return rows.flatMap(({ id, mode, direction, effective, semantic }) => {
    if (effective !== 'compatible' && semantic !== 'compatible') return [];
    const payload = payloads.get(id);
    const context = { id, mode, direction };
    if (
      !payload ||
      [payload.before, payload.after].some(unsupportedValidation)
    ) {
      return [{ ...context, outcome: 'outside-validator-subset' }];
    }
    const [source, target] =
      direction === 'send'
        ? [payload.after, payload.before]
        : [payload.before, payload.after];
    const [sourceValid, targetValid] = validators(Ajv, source, target);
    let testedSourceValues = 0;
    for (const example of candidates([source, target])) {
      if (!sourceValid(example)) continue;
      testedSourceValues++;
      if (!targetValid(example)) {
        return [
          {
            ...context,
            testedSourceValues,
            outcome: 'counterexample',
            reproduction: {
              id,
              mode,
              direction,
              source,
              target,
              example,
              validatorVersion,
            },
          },
        ];
      }
    }
    return [
      {
        ...context,
        testedSourceValues,
        outcome:
          testedSourceValues > 0
            ? 'no-counterexample'
            : 'no-source-valid-sample',
      },
    ];
  });
}
