import { expect, it } from 'vitest';
import { builtinPayloadAnalyzer } from './payload-analyzer';

it.each(['receive', 'send'] as const)(
  'finds a %s type break under a stable root identifier',
  (direction) => {
    const payload = (type: string) => ({
      $id: 'https://example.org/event',
      type: 'object',
      properties: { code: { type } },
    });

    expect(
      builtinPayloadAnalyzer.analyze({
        before: payload('string'),
        after: payload('integer'),
        direction,
      }),
    ).toEqual([
      expect.objectContaining({
        result: 'incompatible',
        path: '/properties/code/type',
        ruleId: 'payload-type-changed',
      }),
    ]);
  },
);

it('recognizes Draft 07 widening with stable root and nested identifiers', () => {
  const payload = (type: string) => ({
    $id: 'https://example.org/event',
    type: 'object',
    properties: {
      code: { $id: 'https://example.org/code', type },
    },
  });

  expect(
    builtinPayloadAnalyzer.analyze({
      before: payload('integer'),
      after: payload('number'),
      direction: 'receive',
      schemaFormat: 'application/schema+json;version=draft-07',
    }),
  ).toEqual([
    expect.objectContaining({
      result: 'compatible',
      path: '/properties/code/type',
      ruleId: 'payload-type-changed',
    }),
  ]);
});

it.each([
  [undefined, ''],
  ['', undefined],
  [undefined, 'https://example.org/event'],
  ['https://example.org/event', undefined],
  ['https://example.org/event', 'https://example.org/event-v2'],
])(
  'treats an unreferenced identifier edit from %s to %s as compatible',
  (before, after) => {
    const payload = ($id: string | undefined) =>
      $id === undefined ? { type: 'string' } : { type: 'string', $id };

    expect(
      builtinPayloadAnalyzer.analyze({
        before: payload(before),
        after: payload(after),
        direction: 'receive',
      }),
    ).toEqual([
      expect.objectContaining({
        result: 'compatible',
        path: '/$id',
        coveredPaths: ['/$id'],
      }),
    ]);
  },
);

it('keeps a relative reference in review when an identifier can redirect it', () => {
  const payload = ($id: string) => ({
    type: 'object',
    properties: {
      code: { $ref: 'code' },
      description: { type: 'string', $id },
    },
  });

  const findings = builtinPayloadAnalyzer.analyze({
    before: payload('https://example.org/v1/code'),
    after: payload('https://example.org/v2/code'),
    direction: 'receive',
  });
  expect(findings).toEqual([
    expect.objectContaining({
      result: 'unknown',
      path: '',
      coveredPaths: [],
    }),
  ]);
});

it('keeps an independent type break beside an unchanged optional reference', () => {
  const payload = (type: string) => ({
    $id: 'https://example.org/event',
    type: 'object',
    properties: {
      code: { type },
      detail: { $ref: 'detail.json' },
    },
  });

  expect(
    builtinPayloadAnalyzer.analyze({
      before: payload('string'),
      after: payload('integer'),
      direction: 'receive',
    }),
  ).toEqual([
    expect.objectContaining({
      result: 'incompatible',
      path: '/properties/code/type',
    }),
  ]);
});

it('compares locally available targets when an identifier redirects a relative reference', () => {
  const payload = (version: number) => ({
    $id: `https://example.org/v${version}/event.json`,
    type: 'object',
    properties: { code: { $ref: 'code.json' } },
    definitions: {
      previous: { $id: 'https://example.org/v1/code.json', type: 'string' },
      current: { $id: 'https://example.org/v2/code.json', type: 'integer' },
    },
  });

  const findings = builtinPayloadAnalyzer.analyze({
    before: payload(1),
    after: payload(2),
    direction: 'receive',
    schemaFormat: 'application/schema+json;version=draft-07',
  });
  expect(findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        result: 'incompatible',
        path: '/properties/code/type',
        ruleId: 'payload-type-changed',
      }),
    ]),
  );
  expect(findings.map(({ result }) => result)).not.toContain('unknown');
});

it('compares intersections whose branches carry distinct identifiers', () => {
  const payload = (minLength: number) => ({
    allOf: [
      { $id: 'https://example.org/type', type: 'string' },
      { $id: 'https://example.org/bounds', minLength },
    ],
  });

  expect(
    builtinPayloadAnalyzer.analyze({
      before: payload(2),
      after: payload(3),
      direction: 'receive',
    }),
  ).toEqual([
    expect.objectContaining({
      result: 'incompatible',
      path: '/allOf',
      ruleId: 'payload-composition-changed',
    }),
  ]);
});

it('keeps a type edit unresolved when a stable identifier accompanies an unsupported constraint', () => {
  const payload = (type: string) => ({
    $id: 'https://example.org/event',
    type,
    not: { type: 'string' },
  });

  expect(
    builtinPayloadAnalyzer.analyze({
      before: payload('string'),
      after: payload('integer'),
      direction: 'receive',
    }),
  ).toEqual([
    expect.objectContaining({
      result: 'unknown',
      path: '/type',
      ruleId: 'payload-constraint-unsupported',
      coveredPaths: [],
    }),
  ]);
});

it('keeps an identifier edit in review when traversal cannot reach the relative reference', () => {
  const siblings = Object.fromEntries(
    Array.from({ length: 8191 }, (_, index) => [
      'field' + index,
      { type: 'string' },
    ]),
  );
  const payload = ($id: string) => ({
    type: 'object',
    properties: {
      ...siblings,
      scope: {
        $id,
        type: 'object',
        properties: { detail: { $ref: 'detail.json' } },
      },
    },
  });

  expect(
    builtinPayloadAnalyzer.analyze({
      before: payload('https://example.org/v1/order'),
      after: payload('https://example.org/v2/order'),
      direction: 'receive',
      schemaFormat: 'application/schema+json;version=draft-07',
    }),
  ).toEqual([
    expect.objectContaining({
      result: 'unknown',
      coveredPaths: [],
    }),
  ]);
});

it('keeps a sibling reference in review after its absolute target identifier changes', () => {
  const payload = ($id: string) => ({
    type: 'object',
    properties: {
      detail: { $ref: 'https://example.org/v1/detail' },
    },
    definitions: {
      Detail: { $id, type: 'string' },
    },
  });

  expect(
    builtinPayloadAnalyzer.analyze({
      before: payload('https://example.org/v1/detail'),
      after: payload('https://example.org/v2/detail'),
      direction: 'receive',
      schemaFormat: 'application/schema+json;version=draft-07',
    }),
  ).toEqual([expect.objectContaining({ result: 'unknown', coveredPaths: [] })]);
});

it.each([8190, 8191])(
  'preserves a type break with %i unchanged sibling fields',
  (count) => {
    const siblings = Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        'field' + index,
        { type: 'string' },
      ]),
    );
    const payload = (type: string) => ({
      type: 'object',
      properties: { code: { type }, ...siblings },
    });

    expect(
      builtinPayloadAnalyzer.analyze({
        before: payload('string'),
        after: payload('integer'),
        direction: 'receive',
      }),
    ).toEqual([
      expect.objectContaining({
        path: '/properties/code/type',
        result: 'incompatible',
      }),
    ]);
  },
);

it('preserves an independent type break beside a shared schema subtree', () => {
  let branch: Record<string, unknown> = { type: 'string' };
  for (let depth = 0; depth < 12; depth++) {
    branch = {
      type: 'object',
      properties: { left: branch, right: branch },
    };
  }
  const payload = (type: string) => ({
    $id: 'https://example.org/event',
    type: 'object',
    properties: { code: { type }, branch },
  });

  expect(
    builtinPayloadAnalyzer.analyze({
      before: payload('string'),
      after: payload('integer'),
      direction: 'receive',
    }),
  ).toEqual([
    expect.objectContaining({
      path: '/properties/code/type',
      result: 'incompatible',
    }),
  ]);
});

it('keeps a sibling reference in review after its plain-name identifier changes', () => {
  const payload = ($id: string) => ({
    type: 'object',
    properties: {
      code: { $id, type: 'string' },
      detail: { $ref: '#code' },
    },
  });

  expect(
    builtinPayloadAnalyzer.analyze({
      direction: 'receive',
      before: payload('#code'),
      after: payload('#new-code'),
      schemaFormat: 'application/schema+json;version=draft-07',
    }),
  ).toMatchObject([{ path: '', result: 'unknown', coveredPaths: [] }]);
});

it('compares Draft 07 targets selected by a percent-encoded plain name', () => {
  const payload = (stringId: string, integerId: string) => ({
    $id: 'https://example.org/order',
    type: 'object',
    properties: { code: { $ref: '#%63ode' } },
    definitions: {
      asString: { $id: stringId, type: 'string' },
      asInteger: { $id: integerId, type: 'integer' },
    },
  });

  const findings = builtinPayloadAnalyzer.analyze({
    before: payload('#code', '#new'),
    after: payload('#new', '#code'),
    direction: 'receive',
    schemaFormat: 'application/schema+json;version=draft-07',
  });

  expect(findings).toEqual([
    expect.objectContaining({
      path: '/properties/code/type',
      result: 'incompatible',
      ruleId: 'payload-type-changed',
    }),
  ]);
});

it('treats an encoded reserved slash as distinct from a path separator', () => {
  const payload = (stringId: string, integerId: string) => ({
    $id: 'https://example.org/order',
    type: 'object',
    properties: { code: { $ref: '/codes/a%2Fb' } },
    definitions: {
      asString: { $id: stringId, type: 'string' },
      asInteger: { $id: integerId, type: 'integer' },
    },
  });

  expect(
    builtinPayloadAnalyzer.analyze({
      before: payload('/codes/a%2Fb', '/codes/a/b'),
      after: payload('/codes/a/b', '/codes/a%2Fb'),
      direction: 'receive',
      schemaFormat: 'application/schema+json;version=draft-07',
    }),
  ).toEqual([
    expect.objectContaining({
      path: '/properties/code/type',
      result: 'incompatible',
      ruleId: 'payload-type-changed',
    }),
  ]);
});

it('preserves a type break when a nested fragment name leaves the outgoing pointer in the same relative resource', () => {
  const payload = (type: string, $id?: string) => ({
    $id: 'folder/',
    type: 'object',
    properties: {
      code: { type },
      nested: {
        ...($id === undefined ? {} : { $id }),
        type: 'object',
        properties: { detail: { $ref: '#/components/schemas/Detail' } },
      },
    },
  });

  expect(
    builtinPayloadAnalyzer.analyze({
      before: payload('string'),
      after: payload('integer', '#child'),
      direction: 'receive',
    }),
  ).toMatchObject([
    { result: 'incompatible', path: '/properties/code/type' },
    { result: 'compatible', path: '/properties/nested/$id' },
  ]);
});

it('treats equivalent relative identifier spellings as compatible beside an unchanged relative reference', () => {
  const payload = ($id: string) => ({
    $id: 'folder/',
    type: 'object',
    properties: {
      nested: {
        $id,
        type: 'object',
        properties: { detail: { $ref: 'detail.json' } },
      },
    },
  });

  expect(
    builtinPayloadAnalyzer.analyze({
      before: payload('child.json'),
      after: payload('./child.json'),
      direction: 'send',
    }),
  ).toMatchObject([{ result: 'compatible', path: '/properties/nested/$id' }]);
});
