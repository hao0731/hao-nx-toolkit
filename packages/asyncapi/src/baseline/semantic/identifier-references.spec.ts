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

it.each([
  ['payload', false],
  ['property', false],
  ['payload', true],
  ['property', true],
] as const)(
  'requires review when an enclosing identifier redirects a nested alias used as a %s (chained: %s)',
  (location, chained) => {
    function revision(id: string) {
      const result = bundle(undefined, 'string');
      const expanded = { type: 'string' };
      const pointer = {
        $ref: chained
          ? '#/components/schemas/AliasContainer/properties/alias'
          : '#/components/schemas/Container/properties/contained',
      };
      if (location === 'payload') {
        Object.assign(result.document.components.schemas, { Order: expanded });
        Object.assign(result.references.components.messages.Order, {
          payload: pointer,
        });
      } else {
        Object.assign(result.document.components.schemas.Order.properties, {
          detail: expanded,
        });
        Object.assign(result.references.components.schemas.Order.properties, {
          detail: pointer,
        });
      }
      Object.assign(result.references.components.schemas, {
        Container: {
          $id: id,
          type: 'object',
          properties: { contained: { $ref: '#/components/schemas/Detail' } },
        },
        ...(chained && {
          AliasContainer: {
            $id: 'https://example.org/alias-container',
            type: 'object',
            properties: {
              alias: {
                $ref: '#/components/schemas/Container/properties/contained',
              },
            },
          },
        }),
      });
      return result;
    }

    const old = revision('https://example.org/v1/container');
    const current = revision('https://example.org/v2/container');
    const compare = (
      before: ReturnType<typeof revision>,
      after: ReturnType<typeof revision>,
    ) =>
      observePayloadChanges(
        before,
        after,
        builtinPayloadAnalyzer,
        [],
      ).observations.map(({ verdict }) => verdict);

    expect(compare(old, old)).toEqual([]);
    expect(compare(old, current)).toMatchObject([
      { path: '', result: 'unknown', coveredPaths: [] },
    ]);
  },
);

it.each([
  '#/components/channels/C/messages/listed/payload',
  '#/components/channels/C/messages/listed/headers',
  '#/components/channels/C/messages/listed/payload/schema',
  '#/components/messageTraits/T/headers',
  '#/components/messageTraits/T/headers/schema',
  '#/channels/C/messages/listed/traits/0/headers',
  '#/channels/C/messages/listed/traits/0/headers/schema',
  '#/components/channels/C/messages/listed/traits/0/headers',
  '#/components/channels/C/messages/listed/traits/0/headers/schema',
  '#/components/messages/M/traits/0/headers',
  '#/components/messages/M/traits/0/headers/schema',
  '#/components/schemas/Container/schema',
])(
  'retains reference scope and independent findings at schema root %s',
  (root) => {
    function revision(id: string, type: string, redirect: boolean) {
      const target = redirect
        ? {
            type: 'object',
            properties: { note: { $ref: '#/components/schemas/Detail' } },
          }
        : {
            type: 'object',
            properties: { code: { $id: 'https://example.org/' + type, type } },
          };
      const expanded = redirect
        ? { type: 'object', properties: { note: { type: 'string' } } }
        : target;
      const result = bundle(undefined, 'string');
      Object.assign(result.document.components.schemas.Order.properties, {
        detail: expanded,
      });
      Object.assign(result.references.components.schemas.Order.properties, {
        detail: { $ref: root + '/properties/contained' },
      });
      const segments = root.slice(2).split('/');
      let cursor: Record<string, unknown> = result.references;
      for (const [index, key] of segments.entries()) {
        const next = cursor[key] ?? (segments[index + 1] === '0' ? [] : {});
        cursor[key] = next;
        if (key === 'schema')
          cursor.schemaFormat = 'application/schema+json;version=draft-07';
        cursor = next as Record<string, unknown>;
      }
      Object.assign(cursor, {
        $id: id,
        type: 'object',
        properties: { contained: target },
      });
      return result;
    }
    const compare = (
      before: ReturnType<typeof revision>,
      after: ReturnType<typeof revision>,
    ) =>
      observePayloadChanges(
        before,
        after,
        builtinPayloadAnalyzer,
        [],
      ).observations.map(({ verdict }) => verdict);

    expect(
      compare(
        revision('https://example.org/v1/container', 'string', true),
        revision('https://example.org/v2/container', 'string', true),
      ),
    ).toMatchObject([{ path: '', result: 'unknown', coveredPaths: [] }]);
    expect(
      compare(
        revision('https://example.org/container', 'string', false),
        revision('https://example.org/container', 'integer', false),
      ),
    ).toMatchObject([
      {
        path: '/properties/detail/properties/code/type',
        result: 'incompatible',
      },
      { path: '/properties/detail/properties/code/$id', result: 'compatible' },
    ]);
  },
);

it.each([
  ['https://example.org/v1/code#', 'https://example.org/v2/code#'],
  ['#code1', '#code2'],
  ['https://example.org/code#first', 'https://example.org/code#second'],
])(
  'preserves independent changes beside a local pointer when $id changes from %s to %s',
  (before, after) => {
    function revision(id: string, type: string) {
      return bundle(undefined, type, (code, detail) => ({
        code: { ...code, $id: id },
        detail,
      }));
    }
    const compare = (type: string) =>
      observePayloadChanges(
        revision(before, 'string'),
        revision(after, type),
        builtinPayloadAnalyzer,
        [],
      ).observations.map(({ verdict }) => verdict);

    expect(compare('string')).toMatchObject([
      { path: '/properties/code/$id', result: 'compatible' },
    ]);
    expect(compare('integer')).toMatchObject([
      { path: '/properties/code/type', result: 'incompatible' },
      { path: '/properties/code/$id', result: 'compatible' },
    ]);
  },
);

it('retains a separate type break with two unchanged nested alias scopes', () => {
  function revision(type: string) {
    const result = bundle(undefined, 'string');
    const detail = {
      type: 'object',
      properties: { code: { type, $id: 'https://example.org/' + type } },
    };
    const aliasContainer = ($id: string, $ref: string) => ({
      $id,
      type: 'object',
      properties: { alias: { $ref } },
    });
    Object.assign(result.document.components.schemas.Order.properties, {
      detail,
    });
    Object.assign(result.references.components.schemas.Order.properties, {
      detail: { $ref: '#/components/schemas/Outer/properties/alias' },
    });
    Object.assign(result.references.components.schemas, {
      Outer: aliasContainer(
        'https://example.org/outer',
        '#/components/schemas/Inner/properties/alias',
      ),
      Inner: aliasContainer(
        'https://example.org/inner',
        '#/components/schemas/Detail',
      ),
      Detail: detail,
    });
    return result;
  }

  const { observations } = observePayloadChanges(
    revision('string'),
    revision('integer'),
    builtinPayloadAnalyzer,
    [],
  );
  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '/properties/detail/properties/code/type', result: 'incompatible' },
    { path: '/properties/detail/properties/code/$id', result: 'compatible' },
  ]);
});

it.each(['string', 'integer'] as const)(
  'compares a plain-name identifier beside a reference with its own base when code becomes %s',
  (type) => {
    const revision = (id: string, type: string) =>
      bundle(undefined, type, (code, detail) => ({
        code: { ...code, $id: id },
        scoped: {
          $id: 'https://example.org/stable',
          type: 'object',
          properties: { detail },
        },
      }));
    const { observations } = observePayloadChanges(
      revision('#code1', 'string'),
      revision('#code2', type),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      ...(type === 'string'
        ? []
        : [{ path: '/properties/code/type', result: 'incompatible' }]),
      { path: '/properties/code/$id', result: 'compatible' },
    ]);
  },
);

it.each(['string', 'integer'] as const)(
  'compares a plain-name identifier enclosing a pointer when code becomes %s',
  (type) => {
    const { observations } = observePayloadChanges(
      bundle('#code1', 'string'),
      bundle('#code2', type),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      ...(type === 'string'
        ? []
        : [{ path: '/properties/code/type', result: 'incompatible' }]),
      { path: '/$id', result: 'compatible' },
    ]);
  },
);

it.each([
  [undefined, ''],
  ['', undefined],
  ['#', ''],
] as const)(
  'compares empty identifier spellings %j and %j beside a reference with its own base',
  (before, after) => {
    const revision = (id: string | undefined, type: string) =>
      bundle(undefined, type, (code, detail) => ({
        code: { ...code, ...(id === undefined ? {} : { $id: id }) },
        scoped: {
          $id: 'https://example.org/stable',
          type: 'object',
          properties: { detail },
        },
      }));
    const { observations } = observePayloadChanges(
      revision(before, 'string'),
      revision(after, 'integer'),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      { path: '/properties/code/type', result: 'incompatible' },
      { path: '/properties/code/$id', result: 'compatible' },
    ]);
  },
);

it.each([
  [
    'relative inherited resources',
    '#container',
    '#container',
    'v1/container.json',
    'v2/container.json',
    undefined,
  ],
  [
    'opaque inherited resources',
    'urn:v1',
    'urn:v2',
    undefined,
    undefined,
    'nested.json',
  ],
])(
  'flags a possible redirect in a nested target with %s',
  (
    _name,
    beforeResource,
    afterResource,
    beforeRelative,
    afterRelative,
    targetId,
  ) => {
    function revision(containerId: string, parentId: string | undefined) {
      const result = bundle(undefined, 'string');
      Object.assign(result.document.components.schemas.Order.properties, {
        detail: { type: 'object', properties: { note: { type: 'string' } } },
      });
      Object.assign(result.references.components.schemas.Order.properties, {
        detail: {
          $ref: '#/components/schemas/Container/properties/parent/properties/contained',
        },
      });
      Object.assign(result.references.components.schemas, {
        Container: {
          $id: containerId,
          type: 'object',
          properties: {
            parent: {
              ...(parentId === undefined ? {} : { $id: parentId }),
              type: 'object',
              properties: {
                contained: {
                  ...(targetId === undefined ? {} : { $id: targetId }),
                  type: 'object',
                  properties: { note: { $ref: '#/components/schemas/Detail' } },
                },
              },
            },
          },
        },
      });
      return result;
    }

    const { observations } = observePayloadChanges(
      revision(beforeResource, beforeRelative),
      revision(afterResource, afterRelative),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      { path: '', result: 'unknown', coveredPaths: [] },
    ]);
  },
);

it('preserves a type break when an absolute identifier gains an empty fragment', () => {
  const { observations } = observePayloadChanges(
    bundle('https://example.org/order', 'string'),
    bundle('https://example.org/order#', 'integer'),
    builtinPayloadAnalyzer,
    [],
  );
  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '/properties/code/type', result: 'incompatible' },
    { path: '/$id', result: 'compatible' },
  ]);
});

function nestedTargetBundle(
  parentId: string,
  child: Record<string, unknown>,
  expanded: Record<string, unknown>,
  placement: 'payload' | 'property',
  siblingRef?: string,
) {
  const result = bundle('https://example.org/order', 'string');
  const target = { $ref: '#/components/schemas/Container/properties/child' };
  Object.assign(result.references.components.schemas, {
    Container: {
      $id: parentId,
      type: 'object',
      properties: { child },
    },
  });
  if (placement === 'payload') {
    result.references.components.messages.Order.payload = target;
    Object.assign(result.document.components.schemas, { Order: expanded });
  } else {
    Object.assign(result.document.components.schemas.Order.properties, {
      code: expanded,
    });
    Object.assign(result.references.components.schemas.Order.properties, {
      code: target,
      detail: siblingRef ? { $ref: siblingRef } : { type: 'string' },
    });
  }
  return result;
}

it.each([
  ['https://example.org/v1/', 'https://example.org/v2/', 'property'],
  ['v1/', 'v2/', 'property'],
  ['urn:v1', 'urn:v2', 'property'],
  ['', 'https://example.org/v2/', 'property'],
  ['https://example.org/v1/', 'https://example.org/v2/', 'payload'],
] as const)(
  'requires review when a fragment-named target inherits a changed base from %j to %j (%s)',
  (before, after, placement) => {
    const target = ($id: string, note: Record<string, unknown>) => ({
      $id,
      type: 'object',
      properties: { note },
    });
    const revision = (parentId: string) =>
      nestedTargetBundle(
        parentId,
        target('#child', { $ref: '#/components/schemas/Detail' }),
        target('#child', { type: 'string' }),
        placement,
      );

    const { observations } = observePayloadChanges(
      revision(before),
      revision(after),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      { path: '', result: 'unknown', coveredPaths: [] },
    ]);
  },
);

it.each([
  ['#container', '#renamed', '#child', 'payload'],
  [
    'https://example.org/v1/',
    'https://example.org/v2/',
    'https://example.org/child#name',
    'property',
  ],
] as const)(
  'keeps a nested target stable when parent %j changes to %j and child identifier stays %j (%s)',
  (before, after, childId, placement) => {
    function revision(parentId: string, type: string) {
      const target = (note: Record<string, unknown>) => ({
        $id: childId,
        type: 'object',
        properties: { code: { type }, note },
      });
      return nestedTargetBundle(
        parentId,
        target({ $ref: '#/components/schemas/Detail' }),
        target({ type: 'string' }),
        placement,
      );
    }

    const { observations } = observePayloadChanges(
      revision(before, 'string'),
      revision(after, 'integer'),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      {
        path:
          placement === 'property'
            ? '/properties/code/properties/code/type'
            : '/properties/code/type',
        result: 'incompatible',
      },
    ]);
  },
);

it.each([
  ['#container', '#a', '#b', 'string'],
  ['folder/', '#a', '#b', 'integer'],
  ['folder/', '#a', undefined, 'string'],
  ['#container', undefined, '#b', 'string'],
  ['urn:container', '#a', '#b', 'integer'],
  ['https://example.org/container/', '#a', '#b', 'string'],
] as const)(
  'compares a pointer-selected child under %j with identifier %j changing to %j and type %j',
  (parentId, before, after, type) => {
    function revision(childId: string | undefined, childType: string) {
      const child = {
        ...(childId === undefined ? {} : { $id: childId }),
        type: childType,
      };
      return nestedTargetBundle(parentId, child, child, 'property');
    }

    const { observations } = observePayloadChanges(
      revision(before, 'string'),
      revision(after, type),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      ...(type === 'string'
        ? []
        : [{ path: '/properties/code/type', result: 'incompatible' }]),
      { path: '/properties/code/$id', result: 'compatible' },
    ]);
  },
);

it('requires review when a reference can name the affected child in an unresolved resource', () => {
  function revision($id: string) {
    const child = { $id, type: 'string' };
    return nestedTargetBundle('folder/', child, child, 'property', '#child');
  }

  const { observations } = observePayloadChanges(
    revision('#child'),
    revision('#renamed'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '', result: 'unknown', coveredPaths: [] },
  ]);
});

function independentlyScopedBundle(
  id: string,
  type: string,
  scope = 'https://example.org/stable?kind=stable',
) {
  return bundle(undefined, type, (code, detail) => ({
    code: { ...code, $id: id },
    scoped: {
      $id: scope,
      type: 'object',
      properties: { detail },
    },
  }));
}

it('preserves a type break when a relative identifier gains an empty fragment', () => {
  const { observations } = observePayloadChanges(
    independentlyScopedBundle('child.json', 'string'),
    independentlyScopedBundle('child.json#', 'integer'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '/properties/code/type', result: 'incompatible' },
    { path: '/properties/code/$id', result: 'compatible' },
  ]);
});

it.each([
  ['/child.json', '/other.json', 'string'],
  ['//foo.org/stable?kind=stable', '//bar.org/stable?kind=stable', 'integer'],
  ['stable?kind=before', 'stable?kind=after', 'integer'],
  ['stable?kind=stable#before', 'stable?kind=stable#after', 'string'],
  ['before/stable?kind=stable', 'after/stable?kind=stable', 'integer'],
] as const)(
  'compares disjoint relative identifiers %s and %s when code becomes %s',
  (before, after, type) => {
    const { observations } = observePayloadChanges(
      independentlyScopedBundle(before, 'string'),
      independentlyScopedBundle(after, type),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      ...(type === 'string'
        ? []
        : [{ path: '/properties/code/type', result: 'incompatible' }]),
      { path: '/properties/code/$id', result: 'compatible' },
    ]);
  },
);

it.each([
  '/stable?kind=stable',
  '//example.org/stable?kind=stable',
  'stable?kind=stable',
  '?kind=stable',
])(
  'requires review when relative identifier %s can name a resolved reference resource',
  (id) => {
    const { observations } = observePayloadChanges(
      independentlyScopedBundle(id, 'string'),
      independentlyScopedBundle('/renamed', 'string'),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      { path: '', result: 'unknown', coveredPaths: [] },
    ]);
  },
);

it.each([
  ['v1/order', 'v2/order', '/nested'],
  [
    '//v1.example.org/order',
    '//v2.example.org/order',
    '//stable.example.org/nested',
  ],
] as const)(
  'preserves the outgoing reference when parent %s changes to %s under stable child %s',
  (before, after, child) => {
    const revision = (id: string, type: string) =>
      bundle(id, type, (code, detail) => ({
        code,
        nested: {
          $id: child,
          type: 'object',
          properties: { detail },
        },
      }));

    const { observations } = observePayloadChanges(
      revision(before, 'string'),
      revision(after, 'integer'),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      { path: '/properties/code/type', result: 'incompatible' },
      { path: '/$id', result: 'compatible' },
    ]);
  },
);

it('preserves the outgoing reference when a relative child walks back over the changed parent directory', () => {
  const revision = (id: string) =>
    bundle(id, 'string', (code, detail) => ({
      code,
      nested: {
        $id: '../nested',
        type: 'object',
        properties: { detail },
      },
    }));

  const { observations } = observePayloadChanges(
    revision('v1/order'),
    revision('v2/order'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '/$id', result: 'compatible' },
  ]);
});

it.each([
  ['v1/order', 'v2/order', 'nested'],
  ['../order', 'order', './nested'],
  ['//v1.example.org/order', '//v2.example.org/order', '/nested'],
  [
    'http://example.org/v1',
    'https://example.org/v2',
    '//stable.example.org/nested',
  ],
] as const)(
  'requires review when parent %s changes to %s and can redirect a reference under child %s',
  (before, after, child) => {
    const revision = (id: string) =>
      bundle(id, 'string', (code, detail) => ({
        code,
        nested: {
          $id: child,
          type: 'object',
          properties: { detail },
        },
      }));

    const { observations } = observePayloadChanges(
      revision(before),
      revision(after),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      { path: '', result: 'unknown', coveredPaths: [] },
    ]);
  },
);

it('compares a nested network-path identifier edit that only changes host casing', () => {
  const revision = (id: string) =>
    bundle('folder/', 'string', (code, detail) => ({
      code,
      nested: {
        $id: id,
        type: 'object',
        properties: { detail },
      },
    }));

  const { observations } = observePayloadChanges(
    revision('//example.org/nested'),
    revision('//EXAMPLE.ORG/nested'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '/properties/nested/$id', result: 'compatible' },
  ]);
});

function networkPathParentBundle(id: string, type: string) {
  return bundle(id, type, (code, detail) => ({
    nested: {
      $id: 'nested',
      type: 'object',
      properties: { code, detail },
    },
  }));
}

it('keeps a nested type break when its inherited host changes only in case and unreserved escaping', () => {
  const { observations } = observePayloadChanges(
    networkPathParentBundle('//User:Secret@%65XAMPLE.ORG:87/order', 'string'),
    networkPathParentBundle('//User:Secret@example.org:87/order', 'integer'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    {
      path: '/properties/nested/properties/code/type',
      result: 'incompatible',
    },
    { path: '/$id', result: 'compatible' },
  ]);
});

it.each([
  '//User:Secret@other.org:87/folder/order',
  '//user:Secret@example.org:87/folder/order',
  '//User:secret@example.org:87/folder/order',
  '//User:Secret@example.org/folder/order',
  '//User:Secret@example.org:87/Folder/order',
])(
  'requires review when %s can redirect a reference under an inherited network-path identifier',
  (id) => {
    const { observations } = observePayloadChanges(
      networkPathParentBundle(
        '//User:Secret@example.org:87/folder/order',
        'string',
      ),
      networkPathParentBundle(id, 'integer'),
      builtinPayloadAnalyzer,
      [],
    );

    expect(observations.map(({ verdict }) => verdict)).toMatchObject([
      { path: '', result: 'unknown', coveredPaths: [] },
    ]);
  },
);

function mqttParentBundle(id: string, type: string) {
  return bundle('mqtt://broker.example.org/order', type, (code, detail) => ({
    code,
    nested: {
      $id: id,
      type: 'object',
      properties: { detail },
    },
  }));
}

it('keeps a type break when a nested network path changes host casing under an MQTT identifier', () => {
  const { observations } = observePayloadChanges(
    mqttParentBundle('//example.org/nested', 'string'),
    mqttParentBundle('//EXAMPLE.ORG/nested', 'integer'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '/properties/code/type', result: 'incompatible' },
    { path: '/properties/nested/$id', result: 'compatible' },
  ]);
});

it('requires review when a network-path identifier can name a resolved reference with different host casing', () => {
  const scope = 'mqtt://example.org/stable';
  const { observations } = observePayloadChanges(
    independentlyScopedBundle('//EXAMPLE.ORG/stable', 'string', scope),
    independentlyScopedBundle('/renamed', 'string', scope),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '', result: 'unknown', coveredPaths: [] },
  ]);
});

it.each([
  ['//User:Secret@other.org:87/nested'],
  ['//user:Secret@example.org:87/nested'],
  ['//User:secret@example.org:87/nested'],
  ['//User:Secret@example.org:88/nested'],
  ['//User:Secret@example.org:87/Nested'],
])('requires review when a nested MQTT scope changes to %s', (id) => {
  const { observations } = observePayloadChanges(
    mqttParentBundle('//User:Secret@example.org:87/nested', 'string'),
    mqttParentBundle(id, 'integer'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '', result: 'unknown', coveredPaths: [] },
  ]);
});

it('requires review when the case of an opaque identifier changes a reference target', () => {
  const { observations } = observePayloadChanges(
    mqttParentBundle('tag:Example.org,2026:nested', 'string'),
    mqttParentBundle('tag:example.org,2026:nested', 'integer'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations.map(({ verdict }) => verdict)).toMatchObject([
    { path: '', result: 'unknown', coveredPaths: [] },
  ]);
});
