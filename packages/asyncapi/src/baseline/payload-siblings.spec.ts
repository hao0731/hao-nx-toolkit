import { expect, it } from 'vitest';
import { builtinPayloadAnalyzer } from './payload-analyzer';

function payload(type: string) {
  return {
    type: 'object',
    required: ['code', 'list'],
    properties: {
      code: { type },
      list: {
        type: 'array',
        minItems: 1,
        items: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
      },
    },
  };
}

function compare(
  direction: 'send' | 'receive',
  schema: (type: string) => unknown = payload,
) {
  return builtinPayloadAnalyzer.analyze({
    before: schema('string'),
    after: schema('integer'),
    direction,
  });
}

const codeBreak = {
  path: '/properties/code/type',
  result: 'incompatible',
  ruleId: 'payload-type-changed',
};

it.each(['receive', 'send'] as const)(
  'reports a %s type break beside a required nonempty array with disjoint item types',
  (direction) => {
    expect(compare(direction)).toContainEqual(
      expect.objectContaining(codeBreak),
    );
  },
);

function constrainedPayload(
  type: string,
  {
    present = 'required',
    minItems = 1,
    items = payload(type).properties.list.items,
    uniqueItems = false,
  }: {
    present?: 'required' | 'optional' | 'count';
    minItems?: number;
    items?: { oneOf: Record<string, unknown>[] };
    uniqueItems?: boolean;
  } = {},
) {
  const base = payload(type);
  return {
    ...base,
    required: present === 'required' ? ['code', 'list'] : ['code'],
    ...(present === 'count' && {
      minProperties: 2,
      additionalProperties: false,
    }),
    properties: {
      ...base.properties,
      list: { type: 'array', items, minItems, uniqueItems },
    },
  };
}

const impossibleItems = { oneOf: [{ type: 'string' }, { type: 'string' }] };

it.each([
  [
    'the impossible sibling is optional',
    { present: 'optional', items: impossibleItems },
  ],
  ['the required array can be empty', { minItems: 0, items: impossibleItems }],
  ['the property count forces a feasible sibling', { present: 'count' }],
] as const)('reports a type break when %s', (_, options) => {
  expect(
    compare('receive', (type) => constrainedPayload(type, options)),
  ).toContainEqual(expect.objectContaining(codeBreak));
});

it.each(['required', 'count'] as const)(
  'does not report a type break when an impossible array is %s',
  (present) => {
    const findings = compare('receive', (type) =>
      constrainedPayload(type, { present, items: impossibleItems }),
    );
    expect(findings.map(({ result }) => result)).not.toContain('incompatible');
    expect(findings).toContainEqual(
      expect.objectContaining({
        path: codeBreak.path,
        result: expect.stringMatching(/^(compatible|unknown)$/),
      }),
    );
  },
);

it.each([
  [
    'a pattern outside the supported constraints',
    { oneOf: [{ type: 'string', pattern: '^x$' }, { type: 'integer' }] },
  ],
  [
    'overlapping number and integer branches',
    { oneOf: [{ type: 'number', multipleOf: 1 }, { type: 'integer' }] },
  ],
] as const)('keeps a necessary sibling in review for %s', (_, { oneOf }) => {
  const findings = compare('receive', (type) =>
    constrainedPayload(type, { items: { oneOf: [...oneOf] } }),
  );
  expect(findings).toEqual([
    expect.objectContaining({ path: codeBreak.path, result: 'unknown' }),
  ]);
});

it('does not overcount disjoint item branches in a unique array', () => {
  const findings = compare('receive', (type) =>
    constrainedPayload(type, {
      minItems: 3,
      uniqueItems: true,
      items: {
        oneOf: [
          { type: 'string', const: 'hello' },
          { type: 'integer', const: 1 },
        ],
      },
    }),
  );
  expect(findings).toContainEqual(
    expect.objectContaining({ path: codeBreak.path, result: 'compatible' }),
  );
});
