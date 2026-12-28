import { expect, it } from 'vitest';
import {
  builtinPayloadAnalyzer,
  type PayloadAnalyzer,
} from './payload-analyzer';

function verifiesTypeChanges(analyzer: PayloadAnalyzer) {
  const before = { type: 'string' };
  const after = { type: 'integer' };
  for (const direction of ['send', 'receive'] as const) {
    expect(analyzer.analyze({ before, after, direction })).toEqual([
      expect.objectContaining({
        result: 'incompatible',
        path: '/type',
        ruleId: 'payload-type-changed',
        coveredPaths: ['/type'],
      }),
    ]);
  }
}

it('rejects a string to integer payload change in either direction', () => {
  verifiesTypeChanges(builtinPayloadAnalyzer);
});

it('checks containment for a widened integer under a nested array item', () => {
  const schema = (type: string) => ({
    type: 'array',
    items: { type: 'object', properties: { description: { type } } },
  });
  const before = schema('integer');
  const after = schema('number');
  for (const [direction, result] of [
    ['send', 'incompatible'],
    ['receive', 'compatible'],
  ] as const) {
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction }),
    ).toEqual([
      expect.objectContaining({
        path: '/items/properties/description/type',
        result,
      }),
    ]);
  }
});

it('compares complete open and closed object constraints in each direction', () => {
  const note = { type: 'string' };
  const open = { type: 'object', properties: {} };
  const optional = { ...open, properties: { note } };
  const required = { ...optional, required: ['note'] };
  const closed = { ...open, additionalProperties: false };
  const closedOptional = { ...optional, additionalProperties: false };
  const reordered = (required: string[]) => ({
    type: 'object',
    properties: { first: note, second: note },
    required,
  });
  for (const [before, after, send, receive] of [
    [optional, required, 'compatible', 'incompatible'],
    [required, optional, 'incompatible', 'compatible'],
    [required, open, 'incompatible', 'compatible'],
    [open, optional, 'compatible', 'incompatible'],
    [closed, closedOptional, 'incompatible', 'compatible'],
    [
      reordered(['first', 'second']),
      reordered(['second', 'first']),
      'compatible',
      'compatible',
    ],
  ] as const) {
    for (const [direction, expected] of [
      ['send', send],
      ['receive', receive],
    ] as const) {
      const results = builtinPayloadAnalyzer.analyze({
        before,
        after,
        direction,
      });
      expect(
        results.length,
        JSON.stringify({ before, after, direction }),
      ).toBeGreaterThan(0);
      expect(results.some(({ result }) => result === 'unknown')).toBe(false);
      expect(results.some(({ result }) => result === 'incompatible')).toBe(
        expected === 'incompatible',
      );
    }
  }
});

it.each([
  [false, 'send', 'compatible'],
  [false, 'receive', 'incompatible'],
  [true, 'send', 'incompatible'],
  [true, 'receive', 'incompatible'],
] as const)(
  'compares an optional object with additionalProperties=%s after replacing a required field (%s)',
  (additionalProperties, direction, result) => {
    const note = {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties,
    };
    const payload = (note: object) => ({
      type: 'object',
      properties: { note },
    });
    expect(
      builtinPayloadAnalyzer.analyze({
        before: payload(note),
        after: payload({ ...note, required: ['other'] }),
        direction,
      }),
    ).toEqual([
      expect.objectContaining({
        path: '/properties/note/required',
        result,
        coveredPaths: ['/properties/note/required'],
      }),
    ]);
  },
);

it.each([
  ['object', 'compatible'],
  [undefined, 'incompatible'],
] as const)(
  'compares a schema with impossible objects against string when its type is %s',
  (type, result) => {
    expect(
      builtinPayloadAnalyzer.analyze({
        before: {
          type: 'string',
          additionalProperties: false,
          required: ['id'],
        },
        after: { type, additionalProperties: false, required: ['id'] },
        direction: 'send',
      }),
    ).toEqual([
      expect.objectContaining({
        path: '/type',
        result,
        coveredPaths: ['/type'],
      }),
    ]);
  },
);

it.each([
  [false, 'compatible'],
  [true, 'incompatible'],
] as const)(
  'checks the parent required set when its required child has additionalProperties=%s',
  (additionalProperties, result) => {
    const detail = {
      type: 'object',
      properties: { id: { type: 'string' } },
      additionalProperties,
    };
    const payload = (required: string[], detailRequired: string[]) => ({
      type: 'object',
      properties: { detail: { ...detail, required: detailRequired } },
      required,
    });
    expect(
      builtinPayloadAnalyzer.analyze({
        before: payload(['detail', 'token'], ['id']),
        after: payload(['detail'], ['other']),
        direction: 'send',
      }),
    ).toEqual([
      expect.objectContaining({ path: '/required', result }),
      expect.objectContaining({ path: '/properties/detail/required', result }),
    ]);
  },
);

it.each([
  ['send', 'compatible'],
  ['receive', 'incompatible'],
] as const)(
  'recognizes a forbidden required key beside an unsupported optional property (%s)',
  (direction, result) => {
    const payload = {
      type: 'object',
      properties: {
        id: { type: 'string' },
        label: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    };
    expect(
      builtinPayloadAnalyzer.analyze({
        before: { ...payload, required: ['id'] },
        after: { ...payload, required: ['absent'] },
        direction,
      }),
    ).toEqual([
      expect.objectContaining({
        path: '/required',
        result,
        coveredPaths: ['/required'],
      }),
    ]);
  },
);

it.each([
  { lock: { type: 'string', enum: [1] }, result: 'compatible' },
  { lock: { type: 'object', not: {} }, result: 'unknown' },
  { lock: { type: 'integer' }, result: 'incompatible' },
] as const)(
  'checks whether a required lock can exist before deciding a required edit ($lock)',
  ({ lock, result }) => {
    const payload = {
      type: 'object',
      properties: { lock, id: { type: 'integer' } },
    };
    const looser = { ...payload, required: ['lock'] };
    const stricter = { ...payload, required: ['lock', 'id'] };
    for (const [direction, before, after] of [
      ['send', stricter, looser],
      ['receive', looser, stricter],
    ] as const) {
      expect(
        builtinPayloadAnalyzer.analyze({ before, after, direction }),
      ).toEqual([
        expect.objectContaining({
          path: '/required',
          result,
          coveredPaths: result === 'unknown' ? [] : ['/required'],
        }),
      ]);
    }
  },
);

it.each([
  { required: ['lock'], result: 'unknown' },
  { required: [], result: 'incompatible' },
] as const)(
  'checks a sibling type change with required properties $required',
  ({ required, result }) => {
    const payload = (type: string) => ({
      type: 'object',
      properties: {
        lock: { type: 'object', not: {} },
        id: { type },
      },
      required,
    });
    const path = '/properties/id/type';
    for (const direction of ['send', 'receive'] as const) {
      expect(
        builtinPayloadAnalyzer.analyze({
          before: payload('string'),
          after: payload('integer'),
          direction,
        }),
      ).toEqual([
        expect.objectContaining({
          path,
          result,
          coveredPaths: result === 'unknown' ? [] : [path],
        }),
      ]);
    }
  },
);

it('propagates a forbidden key through required children with irrelevant item constraints', () => {
  const detail = {
    type: 'object',
    additionalProperties: false,
    properties: { id: { type: 'string' } },
    items: { not: {} },
  };
  const payload = (required: string[], detailRequired: string[]) => ({
    type: 'object',
    properties: { detail: { ...detail, required: detailRequired } },
    required,
  });
  const feasible = payload(['detail', 'token'], ['id']);
  const impossible = payload(['detail'], ['absent']);
  for (const [direction, before, after] of [
    ['send', feasible, impossible],
    ['receive', impossible, feasible],
  ] as const) {
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction }),
    ).toEqual(
      ['/required', '/properties/detail/required'].map((path) =>
        expect.objectContaining({
          path,
          result: 'compatible',
          coveredPaths: [path],
        }),
      ),
    );
  }
});

it('keeps a required edit in review when a required child recurses', () => {
  const properties: Record<string, unknown> = {};
  const lock = { type: 'object', properties, required: ['next'] };
  properties.next = lock;
  const payload = { type: 'object', properties: { lock } };
  expect(
    builtinPayloadAnalyzer.analyze({
      before: { ...payload, required: ['lock', 'id'] },
      after: { ...payload, required: ['lock'] },
      direction: 'send',
    }),
  ).toEqual([
    expect.objectContaining({
      path: '/required',
      result: 'unknown',
      coveredPaths: [],
    }),
  ]);
});

it('recognizes an empty source with a required undeclared property and minProperties', () => {
  const before = {
    type: 'object',
    properties: { id: { type: 'string' } },
    required: ['id'],
    additionalProperties: false,
    minProperties: 1,
  };
  expect(
    builtinPayloadAnalyzer.analyze({
      before,
      after: { ...before, required: ['other'] },
      direction: 'send',
    }),
  ).toEqual([
    expect.objectContaining({
      path: '/required',
      result: 'compatible',
      coveredPaths: ['/required'],
    }),
  ]);
});

it('treats string enums as unordered sets and combines them with the type', () => {
  const schema = (values: string[]) => ({ type: 'string', enum: values });
  for (const [before, after, send, receive] of [
    [schema(['a']), schema(['a', 'b']), 'incompatible', 'compatible'],
    [schema(['a', 'b']), schema(['a']), 'compatible', 'incompatible'],
    [schema(['a', 'b']), schema(['b', 'a']), 'compatible', 'compatible'],
    [{ enum: ['a'] }, schema(['a']), 'compatible', 'compatible'],
  ] as const) {
    for (const [direction, expected] of [
      ['send', send],
      ['receive', receive],
    ] as const) {
      const results = builtinPayloadAnalyzer.analyze({
        before,
        after,
        direction,
      });
      expect(results.length).toBeGreaterThan(0);
      expect(results.every(({ result }) => result === expected)).toBe(true);
    }
  }
});

it('covers schema annotations and keeps unsupported keywords and formats unknown', () => {
  const before = {
    type: 'object',
    description: 'before',
    oneOf: [{ required: ['id'] }],
  };
  const after = {
    type: 'object',
    description: 'after',
    oneOf: [{ required: ['note'] }],
  };
  for (const direction of ['send', 'receive'] as const) {
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          result: 'compatible',
          coveredPaths: ['/description'],
        }),
        expect.objectContaining({
          path: '/oneOf',
          result: 'unknown',
          coveredPaths: [],
        }),
      ]),
    );
    expect(
      builtinPayloadAnalyzer.analyze({
        before: { type: 'string' },
        after: { type: 'integer' },
        schemaFormat: 'application/avro+json;version=1.9.0',
        direction,
      }),
    ).toEqual([
      expect.objectContaining({ result: 'unknown', coveredPaths: [] }),
    ]);
  }
});

it('leaves a type edit unknown when an unsupported constraint can determine compatibility', () => {
  const oneOf = [{ type: 'integer' }];
  expect(
    builtinPayloadAnalyzer.analyze({
      before: { type: 'number', oneOf },
      after: { type: 'integer', oneOf },
      direction: 'receive',
    }),
  ).toEqual([
    expect.objectContaining({
      path: '/type',
      result: 'unknown',
      coveredPaths: [],
    }),
  ]);
});

it.each([
  {
    kind: 'object',
    before: { enum: [{ id: 1 }], properties: { id: { type: 'integer' } } },
    after: { enum: [{ id: 1 }], properties: { id: { type: 'number' } } },
    path: '/properties/id/type',
  },
  {
    kind: 'array',
    before: { enum: [[1]], items: { type: 'number' } },
    after: { enum: [[1]], items: { type: 'integer' } },
    path: '/items/type',
  },
])(
  'leaves nested edits under a non-string $kind enum for review and covers documentation',
  ({ kind, before, after, path }) => {
    for (const direction of ['send', 'receive'] as const) {
      expect(
        builtinPayloadAnalyzer.analyze({
          before: { ...before, type: kind, description: 'Old wording' },
          after: { ...after, type: kind, description: 'New wording' },
          direction,
        }),
      ).toEqual([
        expect.objectContaining({ path, result: 'unknown', coveredPaths: [] }),
        expect.objectContaining({
          path: '/description',
          result: 'compatible',
          coveredPaths: ['/description'],
        }),
      ]);
    }
  },
);

it('treats changed object and array constraints as vacuous for string payloads', () => {
  const before = { type: 'string', required: ['old'] };
  const after = {
    type: 'string',
    required: ['new'],
    items: { type: 'integer' },
  };
  for (const direction of ['send', 'receive'] as const) {
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction }),
    ).toEqual([
      expect.objectContaining({ path: '/items', result: 'compatible' }),
      expect.objectContaining({ path: '/required', result: 'compatible' }),
    ]);
  }
});

it.each([
  {
    kind: 'object',
    constraints: (type: string) => ({ properties: { id: { type } } }),
    path: '/properties/id/type',
  },
  {
    kind: 'array',
    constraints: (type: string) => ({ items: { type } }),
    path: '/items/type',
  },
])(
  'compares nested value changes independently of nullable $kind types',
  ({ kind, constraints, path }) => {
    const nullable = [kind, 'null'];
    for (const [oldType, newType] of [
      [nullable, nullable],
      [nullable, kind],
      [kind, nullable],
    ]) {
      const before = { type: oldType, ...constraints('string') };
      const after = { type: newType, ...constraints('integer') };
      for (const direction of ['send', 'receive'] as const) {
        const sourceType = direction === 'send' ? newType : oldType;
        expect(
          builtinPayloadAnalyzer.analyze({ before, after, direction }),
        ).toEqual([
          ...(oldType === newType
            ? []
            : [
                expect.objectContaining({
                  path: '/type',
                  result:
                    sourceType === nullable ? 'incompatible' : 'compatible',
                  coveredPaths: ['/type'],
                }),
              ]),
          expect.objectContaining({
            path,
            result: 'incompatible',
            coveredPaths: [path],
          }),
        ]);
      }
    }
  },
);

it.each([
  {
    name: 'array items with an empty property map',
    before: { type: 'array' },
    after: { type: 'array', items: { properties: {} } },
    path: '/items',
  },
  {
    name: 'an optional property allowing additional properties',
    before: { type: 'object', properties: {} },
    after: {
      type: 'object',
      properties: { note: { additionalProperties: true } },
    },
    path: '/properties/note',
  },
  {
    name: 'array items with recursively unconstrained children',
    before: { type: 'array' },
    after: {
      type: 'array',
      items: {
        required: [],
        properties: { note: { items: { description: 'Any value' } } },
      },
    },
    path: '/items',
  },
])('accepts receive inputs after adding $name', ({ before, after, path }) => {
  expect(
    builtinPayloadAnalyzer.analyze({ before, after, direction: 'receive' }),
  ).toEqual([
    expect.objectContaining({
      path,
      result: 'compatible',
      coveredPaths: [path],
    }),
  ]);
});

it.each([
  {
    name: 'items with a recursive property restriction',
    before: { type: 'array' },
    after: {
      type: 'array',
      items: { properties: { note: { required: ['text'] } } },
    },
    path: '/items',
    result: 'incompatible',
    coveredPaths: ['/items'],
  },
  {
    name: 'an optional property that rejects additional properties',
    before: { type: 'object', properties: {} },
    after: {
      type: 'object',
      properties: { note: { additionalProperties: false } },
    },
    path: '/properties/note',
    result: 'incompatible',
    coveredPaths: ['/properties/note'],
  },
  {
    name: 'items with a supported type union',
    before: { type: 'array' },
    after: {
      type: 'array',
      items: { type: ['object', 'null'], properties: {} },
    },
    path: '/items',
    result: 'incompatible',
    coveredPaths: ['/items'],
  },
  {
    name: 'an optional property with unsupported child constraints',
    before: { type: 'object', properties: {} },
    after: {
      type: 'object',
      properties: { note: { items: { oneOf: [{}] } } },
    },
    path: '/properties/note',
    result: 'unknown',
    coveredPaths: [],
  },
])(
  'preserves receive restrictions or review after adding $name',
  ({ before, after, path, result, coveredPaths }) => {
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction: 'receive' }),
    ).toEqual([expect.objectContaining({ path, result, coveredPaths })]);
  },
);

it('keeps an integer range equivalent when its bound gains no multiple', () => {
  const before = { type: 'integer', minimum: 0, maximum: 10, multipleOf: 2 };
  const after = { ...before, maximum: 11 };
  for (const direction of ['send', 'receive'] as const) {
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction }),
    ).toEqual([
      expect.objectContaining({
        path: '/maximum',
        result: 'compatible',
        coveredPaths: ['/maximum'],
      }),
    ]);
  }
});

const directionalCases = [
  [
    { type: 'integer', minimum: 0 },
    { type: 'integer', minimum: 10 },
    '/minimum',
    'compatible',
    'incompatible',
  ],
  [
    { type: 'number', maximum: 100 },
    { type: 'number', maximum: 200 },
    '/maximum',
    'incompatible',
    'compatible',
  ],
  [
    { type: 'number', minimum: 0 },
    { type: 'number', exclusiveMinimum: 0 },
    '/exclusiveMinimum',
    'compatible',
    'incompatible',
  ],
  [
    { type: 'integer', exclusiveMaximum: 11 },
    { type: 'integer', maximum: 10 },
    '/maximum',
    'compatible',
    'compatible',
  ],
  [
    { type: 'number', multipleOf: 0.1 },
    { type: 'number', multipleOf: 0.2 },
    '/multipleOf',
    'compatible',
    'incompatible',
  ],
  [
    { type: 'number', minimum: -0.3, maximum: -0.3, multipleOf: 0.1 },
    { type: 'number', minimum: -0.3, maximum: -0.3, multipleOf: 0.2 },
    '/multipleOf',
    'compatible',
    'incompatible',
  ],
  [
    { type: 'string', minLength: 1 },
    { type: 'string', minLength: 5 },
    '/minLength',
    'compatible',
    'incompatible',
  ],
  [
    { type: 'string', maxLength: 50 },
    { type: 'string', maxLength: 100 },
    '/maxLength',
    'incompatible',
    'compatible',
  ],
] as const;

it.each(directionalCases)(
  'compares scalar constraints from %j to %j',
  (before, after, path, send, receive) => {
    for (const [direction, result] of [
      ['send', send],
      ['receive', receive],
    ] as const) {
      expect(
        builtinPayloadAnalyzer.analyze({ before, after, direction }),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path, result, coveredPaths: [path] }),
        ]),
      );
    }
  },
);

it.each([
  [
    { type: 'integer', enum: [1] },
    { type: 'integer', enum: [1, 2] },
    '/enum',
    'incompatible',
    'compatible',
  ],
  [
    { enum: [true, false] },
    { enum: [true] },
    '/enum',
    'compatible',
    'incompatible',
  ],
  [
    { enum: [null, 1] },
    { enum: [1, null] },
    '/enum',
    'compatible',
    'compatible',
  ],
  [{ const: 1 }, { const: '1' }, '/const', 'incompatible', 'incompatible'],
  [
    { const: 'created' },
    { enum: ['created'] },
    '/const',
    'compatible',
    'compatible',
  ],
  [
    { type: 'string' },
    { type: ['string', 'null'] },
    '/type',
    'incompatible',
    'compatible',
  ],
  [
    { type: ['integer', 'null'] },
    { type: ['number', 'null'] },
    '/type',
    'incompatible',
    'compatible',
  ],
  [
    { type: 'integer', enum: [1, 2] },
    { type: 'number', enum: [1, 2] },
    '/type',
    'compatible',
    'compatible',
  ],
  [
    { const: '🚀', maxLength: 2 },
    { const: '🚀', maxLength: 1 },
    '/maxLength',
    'compatible',
    'compatible',
  ],
  [
    { type: 'number', enum: [0.2, 0.3], multipleOf: 0.1 },
    { type: 'number', enum: [0.2, 0.3], multipleOf: 0.2 },
    '/multipleOf',
    'compatible',
    'incompatible',
  ],
  [
    { type: 'integer', minimum: 0, maximum: 1 },
    { enum: [0, 1] },
    '/enum',
    'compatible',
    'compatible',
  ],
] as const)(
  'evaluates scalar value sets from %j to %j',
  (before, after, path, send, receive) => {
    for (const [direction, result] of [
      ['send', send],
      ['receive', receive],
    ] as const) {
      const findings = builtinPayloadAnalyzer.analyze({
        before,
        after,
        direction,
      });
      expect(findings).toEqual(
        expect.arrayContaining([expect.objectContaining({ path, result })]),
      );
      expect(findings.map((finding) => finding.result)).not.toContain(
        'unknown',
      );
      if (result === 'compatible')
        expect(findings.map((finding) => finding.result)).not.toContain(
          'incompatible',
        );
    }
  },
);

it.each([
  [
    { type: 'array', items: { type: 'integer' }, minItems: 0 },
    { type: 'array', items: { type: 'integer' }, minItems: 1 },
    '/minItems',
    'compatible',
    'incompatible',
  ],
  [
    { type: 'array', items: { type: 'integer' }, maxItems: 5 },
    { type: 'array', items: { type: 'integer' }, maxItems: 10 },
    '/maxItems',
    'incompatible',
    'compatible',
  ],
  [
    { type: 'array', uniqueItems: false },
    { type: 'array', uniqueItems: true },
    '/uniqueItems',
    'compatible',
    'incompatible',
  ],
  [
    { type: 'object', minProperties: 1 },
    { type: 'object', minProperties: 2 },
    '/minProperties',
    'compatible',
    'incompatible',
  ],
  [
    { type: 'object', maxProperties: 5 },
    { type: 'object', maxProperties: 10 },
    '/maxProperties',
    'incompatible',
    'compatible',
  ],
  [
    { type: 'object', additionalProperties: { type: 'number' } },
    { type: 'object', additionalProperties: { type: 'integer' } },
    '/additionalProperties',
    'compatible',
    'incompatible',
  ],
  [
    { type: 'object', additionalProperties: { type: 'string' } },
    { type: 'object', additionalProperties: { type: 'boolean' } },
    '/additionalProperties',
    'incompatible',
    'incompatible',
  ],
  [
    { type: 'array', items: { type: 'integer' }, maxItems: 1 },
    {
      type: 'array',
      items: { type: 'integer' },
      maxItems: 1,
      uniqueItems: true,
    },
    '/uniqueItems',
    'compatible',
    'compatible',
  ],
  [
    {
      type: 'array',
      items: { type: 'boolean' },
      uniqueItems: true,
      maxItems: 2,
    },
    {
      type: 'array',
      items: { type: 'boolean' },
      uniqueItems: true,
      maxItems: 3,
    },
    '/maxItems',
    'compatible',
    'compatible',
  ],
  [
    {
      type: 'object',
      properties: { note: { type: 'integer' } },
      additionalProperties: false,
      maxProperties: 2,
    },
    {
      type: 'object',
      properties: { note: { type: 'integer' } },
      additionalProperties: false,
      maxProperties: 1,
    },
    '/maxProperties',
    'compatible',
    'compatible',
  ],
  [
    { type: 'object', additionalProperties: { type: 'integer' } },
    {
      type: 'object',
      additionalProperties: { type: 'integer' },
      properties: { note: { type: 'string' } },
    },
    '/properties/note',
    'incompatible',
    'incompatible',
  ],
] as const)(
  'compares complete collection constraints from %j to %j',
  (before, after, path, send, receive) => {
    for (const [direction, result] of [
      ['send', send],
      ['receive', receive],
    ] as const) {
      expect(
        builtinPayloadAnalyzer.analyze({ before, after, direction }),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path, result, coveredPaths: [path] }),
        ]),
      );
    }
  },
);

it('locates a receiver string limit under the nested array item', () => {
  const payload = (maxLength: number) => ({
    type: 'array',
    items: {
      type: 'object',
      properties: { id: { type: 'string', maxLength } },
    },
  });
  expect(
    builtinPayloadAnalyzer.analyze({
      before: payload(20),
      after: payload(10),
      direction: 'receive',
    }),
  ).toEqual([
    expect.objectContaining({
      path: '/items/properties/id/maxLength',
      result: 'incompatible',
      coveredPaths: ['/items/properties/id/maxLength'],
    }),
  ]);
});

it('leaves a changed length in review when a regex can make the bound redundant', () => {
  const before = { type: 'string', pattern: '^x$', maxLength: 8 };
  expect(
    builtinPayloadAnalyzer.analyze({
      before,
      after: { ...before, maxLength: 1 },
      direction: 'receive',
    }),
  ).toEqual([
    expect.objectContaining({
      path: '/maxLength',
      result: 'unknown',
      coveredPaths: [],
    }),
  ]);
});

it('recognizes an implied required key in a closed object', () => {
  const before = {
    type: 'object',
    minProperties: 1,
    additionalProperties: false,
    properties: { note: { type: 'string' } },
  };
  const after = { ...before, required: ['note'] };
  for (const direction of ['send', 'receive'] as const) {
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction }),
    ).toEqual([
      expect.objectContaining({ path: '/required', result: 'compatible' }),
    ]);
  }
});

it('accepts an item type change when both schemas admit only the empty array', () => {
  const before = { type: 'array', maxItems: 0, items: { type: 'integer' } };
  const after = { ...before, items: { type: 'string' } };
  for (const direction of ['send', 'receive'] as const) {
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction }),
    ).toEqual([
      expect.objectContaining({ path: '/items/type', result: 'compatible' }),
    ]);
  }
});

it('leaves unsupported object enum values in review', () => {
  const before = { type: 'object', enum: [{ id: 1 }] };
  expect(
    builtinPayloadAnalyzer.analyze({
      before,
      after: { ...before, enum: [{ id: 2 }] },
      direction: 'receive',
    }),
  ).toEqual([
    expect.objectContaining({
      path: '/enum',
      result: 'unknown',
      coveredPaths: [],
    }),
  ]);
});

it('returns review when an unknown child is needed to meet an object count', () => {
  const before = {
    type: 'object',
    minProperties: 2,
    additionalProperties: false,
    properties: {
      id: { type: 'integer' },
      note: { type: 'string', pattern: '^a$' },
    },
  };
  expect(
    builtinPayloadAnalyzer.analyze({
      before,
      after: { ...before, maxProperties: 1 },
      direction: 'receive',
    }),
  ).toEqual([
    expect.objectContaining({
      path: '/maxProperties',
      result: 'unknown',
      coveredPaths: [],
    }),
  ]);
});

it.each([
  ['send', 'compatible'],
  ['receive', 'incompatible'],
] as const)(
  'compares a tightened integer intersection for %s',
  (direction, result) => {
    const before = { type: 'integer', allOf: [{ minimum: 0 }] };
    const after = { ...before, allOf: [...before.allOf, { maximum: 10 }] };
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction }),
    ).toEqual([expect.objectContaining({ path: '/allOf', result })]);
  },
);

it.each(['send', 'receive'] as const)(
  'checks additional properties occupied by a required name for %s',
  (direction) => {
    const loose = {
      type: 'object',
      maxProperties: 1,
      required: ['x'],
      additionalProperties: {},
    };
    const strict = { ...loose, additionalProperties: { type: 'string' } };
    const [before, after] =
      direction === 'send' ? [strict, loose] : [loose, strict];
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction }),
    ).toEqual([
      expect.objectContaining({
        path: '/additionalProperties',
        result: 'incompatible',
      }),
    ]);
  },
);

it.each([
  ['null', 'send', 'incompatible'],
  ['null', 'receive', 'compatible'],
  ['integer', 'send', 'compatible'],
  ['integer', 'receive', 'compatible'],
] as const)(
  'compares adding %s to a string-or-number union for %s',
  (added, direction, result) => {
    const before = {
      anyOf: [
        { type: 'string' },
        { type: added === 'null' ? 'integer' : 'number' },
      ],
    };
    const after = { anyOf: [{ type: added }, ...before.anyOf].reverse() };
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction }),
    ).toEqual([expect.objectContaining({ path: '/anyOf', result })]);
  },
);

it.each([
  ['send', 'add', 'incompatible'],
  ['receive', 'add', 'compatible'],
  ['send', 'reorder', 'compatible'],
  ['receive', 'reorder', 'compatible'],
] as const)(
  'compares disjoint tagged variants on %s when branches %s',
  (direction, edit, result) => {
    const variant = (tag: string) => ({
      type: 'object',
      required: ['event'],
      properties: { event: { const: tag } },
      additionalProperties: false,
    });
    const before = { oneOf: [variant('A'), variant('B')] };
    const after = {
      oneOf:
        edit === 'add'
          ? [...before.oneOf, variant('C')]
          : [...before.oneOf].reverse(),
    };
    expect(
      builtinPayloadAnalyzer.analyze({ before, after, direction }),
    ).toEqual([expect.objectContaining({ path: '/oneOf', result })]);
  },
);

it('compares a union with an alternative already covered jointly by two others', () => {
  const before = { anyOf: [{ const: 'created' }, { const: 'deleted' }] };
  const after = { anyOf: [...before.anyOf, { enum: ['created', 'deleted'] }] };
  expect(
    builtinPayloadAnalyzer.analyze({ before, after, direction: 'send' }),
  ).toEqual([
    expect.objectContaining({ path: '/anyOf', result: 'compatible' }),
  ]);
});

it.each([
  ['/pattern', { type: 'string' }, { pattern: '^A' }, /regular expression/i],
  [
    '/format',
    { type: 'string' },
    { format: 'account-code' },
    /format validator/i,
  ],
  ['/not', {}, { not: { type: 'string' } }, /negation/i],
  [
    '/if',
    { then: { type: 'string' } },
    { if: { const: true } },
    /conditional/i,
  ],
  [
    '/oneOf',
    { oneOf: [{ type: 'integer' }, { type: 'string' }] },
    { oneOf: [{ type: 'integer' }, { type: 'string' }, { type: 'number' }] },
    /mutually exclusive/i,
  ],
] as const)(
  'explains unresolved compatibility at %s',
  (path, before, change, reason) => {
    expect(
      builtinPayloadAnalyzer.analyze({
        before,
        after: { ...before, ...change },
        direction: 'receive',
      }),
    ).toEqual([
      expect.objectContaining({
        path,
        result: 'unknown',
        reason: expect.stringMatching(reason),
      }),
    ]);
  },
);

it('attributes an unresolved recursive branch while retaining a provable sibling break', () => {
  const recursive = (type: string) => {
    const properties: Record<string, unknown> = { id: { type } };
    const node = { type: 'object', properties };
    properties.next = node;
    return node;
  };
  expect(
    builtinPayloadAnalyzer.analyze({
      before: recursive('string'),
      after: recursive('integer'),
      direction: 'receive',
    }),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: '/properties/next',
        result: 'unknown',
        reason: expect.stringMatching(/recursive reference/i),
      }),
      expect.objectContaining({
        path: '/properties/id/type',
        result: 'incompatible',
      }),
    ]),
  );
});

it.each([64, 4096])(
  'returns a path and reason when schema analysis reaches its depth limit with %d items levels',
  (levels) => {
    const deepArray = (type: string) => {
      let items: object = { type };
      for (let depth = 0; depth < levels; depth++)
        items = { type: 'array', items };
      return items;
    };
    expect(
      builtinPayloadAnalyzer.analyze({
        before: deepArray('string'),
        after: deepArray('integer'),
        direction: 'receive',
      }),
    ).toEqual([
      expect.objectContaining({
        path: expect.stringMatching(/^(\/items)+$/),
        result: 'unknown',
        reason: expect.stringMatching(/analysis limit/i),
      }),
    ]);
  },
);

it('intersects the same declared property despite different parser schema IDs', () => {
  const branch = (id: string, constraints: object) => ({
    type: 'object',
    required: ['reading'],
    properties: {
      reading: { type: 'integer', 'x-parser-schema-id': id, ...constraints },
    },
    additionalProperties: false,
  });
  const before = { allOf: [branch('baseline-reading', { minimum: 0 })] };
  const after = {
    allOf: [
      branch('first-reading', { minimum: 0 }),
      branch('second-reading', { maximum: 10 }),
    ],
  };
  expect(
    builtinPayloadAnalyzer.analyze({ before, after, direction: 'receive' }),
  ).toEqual([
    expect.objectContaining({ path: '/allOf', result: 'incompatible' }),
  ]);
});

it('shows a provable composition break within reachable array items', () => {
  const before = {
    type: 'array',
    items: { anyOf: [{ type: 'null' }, { type: 'string' }] },
  };
  const after = { type: 'array', items: { anyOf: [{ type: 'string' }] } };
  expect(
    builtinPayloadAnalyzer.analyze({ before, after, direction: 'receive' }),
  ).toEqual([
    expect.objectContaining({ path: '/items/anyOf', result: 'incompatible' }),
  ]);
});

it('preserves a closed branch’s property scope when another branch requires a new key', () => {
  const closed = {
    type: 'object',
    additionalProperties: false,
    properties: { id: { type: 'string' } },
  };
  const before = { allOf: [closed, { required: ['id'] }] };
  const after = {
    allOf: [
      closed,
      { properties: { tag: { type: 'string' } }, required: ['id', 'tag'] },
    ],
  };
  expect(
    builtinPayloadAnalyzer.analyze({ before, after, direction: 'receive' }),
  ).toEqual([
    expect.objectContaining({ path: '/allOf', result: 'incompatible' }),
  ]);
});

it('changes a description without opening review on an unchanged pattern or format', () => {
  const before = {
    type: 'string',
    pattern: '^AC-',
    format: 'account-code',
    description: 'Before',
  };
  const after = { ...before, description: 'After' };
  expect(
    builtinPayloadAnalyzer.analyze({ before, after, direction: 'receive' }),
  ).toEqual([
    expect.objectContaining({ path: '/description', result: 'compatible' }),
  ]);
});

it('keeps oneOf in review when a discriminator name does not establish exclusive tags', () => {
  const variant = (tag: string) => ({
    type: 'object',
    properties: { tag: { const: tag } },
  });
  const before = { discriminator: 'tag', oneOf: [variant('A'), variant('B')] };
  const after = { ...before, oneOf: [...before.oneOf, variant('C')] };
  expect(
    builtinPayloadAnalyzer.analyze({ before, after, direction: 'receive' }),
  ).toEqual([
    expect.objectContaining({
      path: '/oneOf',
      result: 'unknown',
      reason: expect.stringMatching(/mutually exclusive/i),
    }),
  ]);
});

it('attributes an oversized composition to its branch limit', () => {
  const before = { anyOf: [{ const: 0 }] };
  const after = {
    anyOf: Array.from({ length: 25 }, (_, value) => ({ const: value })),
  };
  expect(
    builtinPayloadAnalyzer.analyze({ before, after, direction: 'send' }),
  ).toEqual([
    expect.objectContaining({
      path: '/anyOf',
      result: 'unknown',
      reason: expect.stringMatching(/analysis limit/i),
    }),
  ]);
});
