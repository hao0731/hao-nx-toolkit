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
