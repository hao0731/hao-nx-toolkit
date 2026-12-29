import { expect, it } from 'vitest';
import { builtinPayloadAnalyzer } from '../payload-analyzer';
import { observePayloadChanges } from './preview';

function bundle(
  id: string | undefined,
  type: string,
  propertiesFor: (
    code: Record<string, unknown>,
    detail: Record<string, unknown>,
  ) => Record<string, Record<string, unknown>> = (code, detail) => ({
    code,
    detail,
  }),
) {
  const document = (detail: Record<string, unknown>) => ({
    channels: {
      orders: {
        address: 'orders',
        messages: {
          order: { $ref: '#/components/messages/Order' },
        },
      },
    },
    operations: {
      receiveOrder: {
        action: 'receive',
        channel: { $ref: '#/channels/orders' },
      },
    },
    components: {
      messages: {
        Order: {
          payload: { $ref: '#/components/schemas/Order' },
        },
      },
      schemas: {
        Order: {
          ...(id === undefined ? {} : { $id: id }),
          type: 'object',
          properties: propertiesFor({ type }, detail),
        },
        Detail: { type: 'string' },
      },
    },
  });
  return {
    document: document({ type: 'string', 'x-parser-schema-id': 'Detail' }),
    references: document({ $ref: '#/components/schemas/Detail' }),
  };
}

it('requires review when an identifier edit could redirect a reference that the parser expanded', () => {
  const { observations } = observePayloadChanges(
    bundle('https://example.org/v1/order', 'string'),
    bundle('https://example.org/v2/order', 'string'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations).toMatchObject([
    { operation: 'receiveOrder', verdict: { path: '', result: 'unknown' } },
  ]);
});

it('keeps a type break beside a reference under an unchanged identifier', () => {
  const { observations } = observePayloadChanges(
    bundle('https://example.org/order', 'string'),
    bundle('https://example.org/order', 'integer'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations).toMatchObject([
    {
      operation: 'receiveOrder',
      verdict: { path: '/properties/code/type', result: 'incompatible' },
    },
  ]);
});

it('compares an unreferenced identifier edit independently of an unused schema with references', () => {
  function revision(id: string) {
    const { document, references } = bundle(id, 'string');
    references.components.schemas.Order.properties.detail = { type: 'string' };
    return {
      document,
      references: {
        ...references,
        components: {
          ...references.components,
          schemas: {
            ...references.components.schemas,
            Unused: {
              properties: { detail: { $ref: '#/components/schemas/Detail' } },
            },
          },
        },
      },
    };
  }

  const { observations } = observePayloadChanges(
    revision('https://example.org/v1/order'),
    revision('https://example.org/v2/order'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations).toMatchObject([
    {
      operation: 'receiveOrder',
      verdict: { path: '/$id', result: 'compatible' },
    },
  ]);
});

it.each([
  ['string', [{ path: '/properties/code/$id', result: 'compatible' }]],
  [
    'integer',
    [
      { path: '/properties/code/type', result: 'incompatible' },
      { path: '/properties/code/$id', result: 'compatible' },
    ],
  ],
] as const)(
  'compares a code identifier edit beside a local reference when code becomes %s',
  (type, expected) => {
    function revision(id: string, type: string) {
      return bundle(undefined, type, (code, detail) => ({
        code: { ...code, $id: id },
        detail,
      }));
    }

    const { observations } = observePayloadChanges(
      revision('https://example.org/code', 'string'),
      revision('https://example.org/v2/code', type),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject(expected);
  },
);

it('keeps an independent type break when a different sibling identifier changes', () => {
  function revision(id: string, type: string) {
    return bundle('https://example.org/order', type, (code, detail) => ({
      code,
      label: { $id: id, type: 'string' },
      detail,
    }));
  }

  const { observations } = observePayloadChanges(
    revision('https://example.org/v1/label', 'string'),
    revision('https://example.org/v2/label', 'integer'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '/properties/code/type', result: 'incompatible' },
    { path: '/properties/label/$id', result: 'compatible' },
  ]);
});

it('compares an outer identifier edit when a nested identifier keeps the reference target stable', () => {
  function revision(id: string) {
    return bundle(id, 'string', (code, detail) => ({
      code,
      nested: {
        $id: 'https://example.org/nested',
        type: 'object',
        properties: { detail },
      },
    }));
  }

  const { observations } = observePayloadChanges(
    revision('https://example.org/v1/order'),
    revision('https://example.org/v2/order'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '/$id', result: 'compatible' },
  ]);
});

it('requires review when a referenced component changes the base of its own reference', () => {
  function revision(id: string) {
    const result = bundle('https://example.org/order', 'string');
    const detail = ($ref?: string) => ({
      $id: id,
      type: 'object',
      properties: { note: $ref ? { $ref } : { type: 'string' } },
    });
    Object.assign(result.document.components.schemas.Order.properties, {
      detail: detail(),
    });
    Object.assign(result.document.components.schemas, {
      Detail: detail(),
    });
    Object.assign(result.references.components.schemas, {
      Detail: detail('#/components/schemas/Note'),
      Note: { type: 'string' },
    });
    return result;
  }

  const { observations } = observePayloadChanges(
    revision('https://example.org/v1/detail'),
    revision('https://example.org/v2/detail'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '', result: 'unknown' },
  ]);
});

it('requires review if a wide payload obscures an identifier scope the parser expanded', () => {
  function revision(id: string) {
    return bundle(undefined, 'string', (_, detail) => ({
      ...Object.fromEntries(
        Array.from({ length: 8191 }, (_, index) => [
          'field' + index,
          { type: 'string' },
        ]),
      ),
      scope: { $id: id, type: 'object', properties: { detail } },
    }));
  }

  const { observations } = observePayloadChanges(
    revision('https://example.org/v1/scope'),
    revision('https://example.org/v2/scope'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '', result: 'unknown', coveredPaths: [] },
  ]);
});
