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
  { lock: { type: 'string', enum: [1] }, result: 'unknown' },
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

it('keeps a required edit under an unsupported object constraint in review', () => {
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
      result: 'unknown',
      coveredPaths: [],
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
  'leaves nested edits under an unsupported nullable $kind type for review',
  ({ kind, constraints, path }) => {
    const nullable = [kind, 'null'];
    for (const [oldType, newType] of [
      [nullable, nullable],
      [nullable, kind],
      [kind, nullable],
    ]) {
      const before = { type: oldType, ...constraints('string') };
      const after = { type: newType, ...constraints('integer') };
      const paths = oldType === newType ? [path] : ['/type', path];
      for (const direction of ['send', 'receive'] as const) {
        expect(
          builtinPayloadAnalyzer.analyze({ before, after, direction }),
        ).toEqual(
          paths.map((path) =>
            expect.objectContaining({
              path,
              result: 'unknown',
              coveredPaths: [],
            }),
          ),
        );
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
    name: 'items with an unsupported type',
    before: { type: 'array' },
    after: {
      type: 'array',
      items: { type: ['object', 'null'], properties: {} },
    },
    path: '/items',
    result: 'unknown',
    coveredPaths: [],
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
