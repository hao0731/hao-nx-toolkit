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

it.each([
  [
    'string',
    [{ path: '/properties/detail/properties/code/$id', result: 'compatible' }],
  ],
  [
    'integer',
    [
      {
        path: '/properties/detail/properties/code/type',
        result: 'incompatible',
      },
      { path: '/properties/detail/properties/code/$id', result: 'compatible' },
    ],
  ],
] as const)(
  'compares an unused identifier inside a referenced component when code becomes %s',
  (type, expected) => {
    function revision(id: string, type: string) {
      const result = bundle(undefined, 'string');
      const detail = {
        type: 'object',
        properties: { code: { $id: id, type } },
      };
      Object.assign(result.document.components.schemas.Order.properties, {
        detail: { ...detail, 'x-parser-schema-id': 'Detail' },
      });
      Object.assign(result.references.components.schemas, { Detail: detail });
      return result;
    }

    const { observations } = observePayloadChanges(
      revision('https://example.org/v1/code', 'string'),
      revision('https://example.org/v2/code', type),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject(expected);
  },
);

it('compares an unused component identifier when the original pointer still selects the same component', () => {
  function revision(id: string) {
    const result = bundle(undefined, 'string');
    const detail = { $id: id, type: 'string' };
    Object.assign(result.document.components.schemas.Order.properties, {
      detail: { ...detail, 'x-parser-schema-id': 'Detail' },
    });
    Object.assign(result.references.components.schemas, { Detail: detail });
    return result;
  }

  const { observations } = observePayloadChanges(
    revision('https://example.org/v1/detail'),
    revision('https://example.org/v2/detail'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '/properties/detail/$id', result: 'compatible' },
  ]);
});

it('keeps a type break past the scope budget with a stable identifier and reference', () => {
  const siblings = Object.fromEntries(
    Array.from({ length: 8191 }, (_, index) => [
      'field' + index,
      { type: 'string' },
    ]),
  );
  function revision(type: string) {
    return bundle('https://example.org/order', type, (code, detail) => ({
      code,
      detail,
      ...siblings,
    }));
  }

  const { observations } = observePayloadChanges(
    revision('string'),
    revision('integer'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '/properties/code/type', result: 'incompatible' },
  ]);
});

it.each(['string', 'integer'] as const)(
  'keeps the verdicts for a child reached through a local component alias when code becomes %s',
  (type) => {
    function revision(id: string, type: string) {
      const result = bundle(undefined, 'string');
      const detail = {
        type: 'object',
        properties: { code: { $id: id, type } },
      };
      Object.assign(result.document.components.schemas.Order.properties, {
        detail: { ...detail, 'x-parser-schema-id': 'Detail' },
      });
      Object.assign(result.references.components.schemas.Order.properties, {
        detail: { $ref: '#/components/schemas/Alias' },
      });
      Object.assign(result.references.components.schemas, {
        Alias: { $ref: '#/components/schemas/Detail' },
        Detail: detail,
      });
      return result;
    }

    const { observations } = observePayloadChanges(
      revision('https://example.org/v1/code', 'string'),
      revision('https://example.org/v2/code', type),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      ...(type === 'integer'
        ? [
            {
              path: '/properties/detail/properties/code/type',
              result: 'incompatible',
            },
          ]
        : []),
      { path: '/properties/detail/properties/code/$id', result: 'compatible' },
    ]);
  },
);

it.each([undefined, 'https://example.org/container'])(
  'compares an identifier-only edit through an escaped nested pointer with enclosing ID %s',
  (enclosingId) => {
    function revision(id: string) {
      const result = bundle(undefined, 'string');
      const detail = {
        type: 'object',
        properties: { code: { $id: id, type: 'string' } },
      };
      Object.assign(result.document.components.schemas.Order.properties, {
        detail: { ...detail, 'x-parser-schema-id': '<anonymous-schema-1>' },
      });
      Object.assign(result.references.components.schemas.Order.properties, {
        detail: { $ref: '#/components/schemas/Container/properties/deep~1~0' },
      });
      Object.assign(result.references.components.schemas, {
        Container: {
          ...(enclosingId === undefined ? {} : { $id: enclosingId }),
          type: 'object',
          properties: { 'deep/~': detail },
        },
      });
      return result;
    }

    const { observations } = observePayloadChanges(
      revision('https://example.org/v1/code'),
      revision('https://example.org/v2/code'),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      { path: '/properties/detail/properties/code/$id', result: 'compatible' },
    ]);
  },
);

it('compares a schema pointed to in another channel message', () => {
  function revision(id: string, type: string) {
    const result = bundle(undefined, 'string');
    const detail = { type: 'object', properties: { code: { $id: id, type } } };
    Object.assign(result.document.components.schemas.Order.properties, {
      detail: { ...detail, 'x-parser-schema-id': '<anonymous-schema-1>' },
    });
    Object.assign(result.references.components.schemas.Order.properties, {
      detail: { $ref: '#/channels/catalog/messages/listed/payload' },
    });
    Object.assign(result.references.channels, {
      catalog: {
        address: 'catalog',
        messages: { listed: { payload: detail } },
      },
    });
    return result;
  }

  const { observations } = observePayloadChanges(
    revision('https://example.org/v1/code', 'string'),
    revision('https://example.org/v2/code', 'integer'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    {
      path: '/properties/detail/properties/code/type',
      result: 'incompatible',
    },
    { path: '/properties/detail/properties/code/$id', result: 'compatible' },
  ]);
});

it.each(['payload', 'property'] as const)(
  'requires review when an enclosing identifier changes a reference in a nested target used as a %s',
  (location) => {
    function revision(id: string) {
      const result = bundle(undefined, 'string');
      Object.assign(result.document.components.schemas.Order.properties, {
        detail: { type: 'object', properties: { note: { type: 'string' } } },
      });
      const pointer = {
        $ref: '#/components/schemas/Container/properties/contained',
      };
      if (location === 'payload') {
        Object.assign(result.document.components.schemas, {
          Order: { type: 'object', properties: { note: { type: 'string' } } },
        });
        Object.assign(result.references.components.messages.Order, {
          payload: pointer,
        });
      } else {
        Object.assign(result.references.components.schemas.Order.properties, {
          detail: pointer,
        });
      }
      Object.assign(result.references.components.schemas, {
        Container: {
          $id: id,
          type: 'object',
          properties: {
            contained: {
              type: 'object',
              properties: { note: { $ref: '#/components/schemas/Detail' } },
            },
          },
        },
      });
      return result;
    }

    const { observations } = observePayloadChanges(
      revision('https://example.org/v1/container'),
      revision('https://example.org/v2/container'),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      { path: '', result: 'unknown', coveredPaths: [] },
    ]);
  },
);
