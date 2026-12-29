import { beforeEach, expect, it, vi } from 'vitest';
import { resolveComparisonEngine } from '../compare';
import { resolveAsyncApiTool } from '../../tools/resolve';

vi.mock('../../tools/resolve');

const diff = vi.fn();
beforeEach(() => {
  diff.mockReset();
  vi.mocked(resolveAsyncApiTool).mockReturnValue({
    version: '0.6.1',
    bin: () => {
      throw new Error('Unexpected binary request');
    },
    load: () => ({ diff }),
  });
});

function bundle(type: string) {
  const document = {
    channels: {
      orders: {
        address: 'orders',
        messages: { order: { payload: { type } } },
      },
    },
    operations: {
      receiveOrder: {
        action: 'receive',
        channel: { $ref: '#/channels/orders' },
      },
    },
  };
  return { text: JSON.stringify(document), document, references: document };
}

it.each(['missing', 'non-breaking'] as const)(
  'previews an input type break with %s native evidence and preserves the active result',
  (native) => {
    const path = '/channels/orders/messages/order/payload/type';
    diff.mockReturnValue({
      getOutput: () => ({
        changes:
          native === 'missing'
            ? []
            : [
                {
                  type: native,
                  action: 'edit',
                  path,
                  before: 'string',
                  after: 'integer',
                },
              ],
      }),
    });
    const engine = resolveComparisonEngine(process.cwd());
    const before = bundle('string');
    const after = bundle('integer');
    const policy = { mode: 'enforce', unclassified: 'error' } as const;
    const active = engine.compare(before, after, policy, undefined, null);

    const comparison = engine.compareWithPreview(
      before,
      after,
      policy,
      undefined,
      null,
    );

    expect(comparison.findings).toEqual(active);
    expect(active.every(({ action }) => action === 'pass')).toBe(true);
    expect(comparison.preview).toMatchObject([
      {
        operation: 'receiveOrder',
        messageName: 'order',
        direction: 'receive',
        schemaPath: '/type',
        ruleId: 'payload-type-changed',
        active:
          native === 'missing'
            ? []
            : [{ classification: 'non-breaking', action: 'pass' }],
        proposed: { classification: 'breaking', action: 'fail' },
        native:
          native === 'missing'
            ? []
            : [{ path, nativeClassification: 'non-breaking' }],
        reason: expect.stringMatching(/string.*integer/),
      },
    ]);
  },
);

it('preserves native review for an ambiguous operation when another use proves compatibility', () => {
  function revision(values: string[]) {
    const { document } = bundle('string');
    return {
      ...document,
      channels: {
        orders: {
          address: 'orders',
          messages: { order: { payload: { type: 'string', enum: values } } },
        },
      },
      operations: {
        ...document.operations,
        uncertain: { ...document.operations.receiveOrder, action: 'send' },
      },
    };
  }
  const before = revision(['old']);
  const after = revision(['old', 'new']);
  // The selected schema stays matched, but a changed direction has no
  // single containment direction that can establish compatibility.
  after.operations.uncertain.action = 'receive';
  const path = '/channels/orders/messages/order/payload/enum/1';
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [{ path, action: 'add', type: 'unclassified' }],
    }),
  });
  const engine = resolveComparisonEngine(process.cwd());
  const findings = engine.compare(
    { document: before, references: before, text: JSON.stringify(before) },
    { document: after, references: after, text: JSON.stringify(after) },
    { mode: 'enforce', unclassified: 'error' },
  );

  expect(findings).toMatchObject([
    {
      path,
      classification: 'unclassified',
      classificationSource: 'native',
      action: 'fail',
    },
    {
      operation: 'receiveOrder',
      schemaPath: '/enum',
      classification: 'non-breaking',
      action: 'pass',
    },
    {
      operation: 'uncertain',
      location: '/operations/uncertain/action',
      classification: 'breaking',
      action: 'fail',
    },
  ]);
});

function nestedBundle(
  position: 'additionalProperties' | 'oneOf',
  value: Record<string, string>,
) {
  const base = bundle('object').document;
  const revision = (nested: object) => ({
    ...base,
    components: { schemas: { Value: value } },
    channels: {
      orders: {
        address: 'orders',
        messages: {
          order: {
            payload: {
              type: 'object',
              [position]: position === 'oneOf' ? [nested] : nested,
            },
          },
        },
      },
    },
  });
  const references = revision({ $ref: '#/components/schemas/Value' });
  return {
    text: JSON.stringify(references),
    references,
    document: revision(value),
  };
}

// Supplementary coverage for the composition positions tracked by the same alias indexing.
it.each([
  ['additionalProperties', 'additionalProperties/type'],
  ['oneOf', 'oneOf/0/type'],
] as const)('honors a component override under %s', (position, relative) => {
  const component = '/components/schemas/Value/type';
  const inline = '/channels/orders/messages/order/payload/' + relative;
  diff.mockImplementation((_, __, { override }) => ({
    getOutput: () => ({
      changes: [component, inline].map((path) => ({
        path,
        type: override?.[path]?.edit ?? 'unclassified',
        action: 'edit',
        before: 'string',
        after: 'integer',
      })),
    }),
  }));
  const engine = resolveComparisonEngine(process.cwd());
  const findings = engine.compare(
    nestedBundle(position, { type: 'string' }),
    nestedBundle(position, { type: 'integer' }),
    { mode: 'enforce', unclassified: 'error' },
    {
      [component]: {
        add: 'non-breaking',
        remove: 'non-breaking',
        edit: 'non-breaking',
      },
    },
  );

  expect(findings).toMatchObject([
    {
      classification: 'non-breaking',
      classificationSource: 'override',
      action: 'pass',
      operation: 'receiveOrder',
      nativeEdits: [
        { path: component, overrideClassification: 'non-breaking' },
        { path: inline },
      ],
    },
  ]);
});

it('keeps an uncovered dictionary constraint in review beside a narrower override', () => {
  const path = '/components/schemas/Value/type';
  diff.mockImplementation((_, __, { override }) => ({
    getOutput: () => ({
      changes: [
        {
          path,
          type: override?.[path]?.edit ?? 'unclassified',
          action: 'edit',
          before: 'string',
          after: 'integer',
        },
      ],
    }),
  }));

  const { findings } = resolveComparisonEngine(
    process.cwd(),
  ).compareWithPreview(
    nestedBundle('additionalProperties', {
      type: 'string',
      pattern: '^order-',
    }),
    nestedBundle('additionalProperties', {
      type: 'integer',
      pattern: '^invoice-',
    }),
    { mode: 'enforce', unclassified: 'error' },
    {
      [path]: {
        add: 'non-breaking',
        remove: 'non-breaking',
        edit: 'non-breaking',
      },
    },
  );

  expect(findings).toMatchObject([
    {
      path,
      classification: 'non-breaking',
      classificationSource: 'override',
      action: 'pass',
      operation: 'receiveOrder',
      schemaPath: '/additionalProperties/type',
    },
    {
      classification: 'unclassified',
      classificationSource: 'payload-analyzer',
      action: 'fail',
      operation: 'receiveOrder',
      schemaPath: '/additionalProperties',
    },
  ]);
});

function senderBundle(schema: unknown, schemaFormat?: string) {
  const payload =
    schemaFormat === undefined ? schema : { schemaFormat, schema };
  const document = {
    asyncapi: '3.0.0',
    channels: { orders: { messages: { order: { payload } } } },
    operations: {
      sendOrder: {
        action: 'send',
        channel: { $ref: '#/channels/orders' },
      },
    },
  };
  return { text: JSON.stringify(document), document, references: document };
}

it.each([
  [undefined, undefined, 'asyncapi-3.0.0'],
  [undefined, 'application/vnd.aai.asyncapi;version=3.0.0', 'asyncapi-3.0.0'],
  [
    'application/vnd.aai.asyncapi+json;version=3.0.0',
    'application/vnd.aai.asyncapi+yaml;version=3.0.0',
    'asyncapi-3.0.0',
  ],
  [
    'application/schema+json;version=draft-07',
    'application/schema+json;version=draft-07',
    'json-schema-draft-07',
  ],
  [
    'application/schema+yaml;version=draft-07',
    'application/schema+yaml;version=draft-07',
    'json-schema-draft-07',
  ],
  [
    'application/schema+json;version=draft-07',
    'application/schema+yaml;version=draft-07',
    'json-schema-draft-07',
  ],
])(
  'reports a sender enum expansion with format %s to %s under %s',
  (beforeFormat, afterFormat, dialect) => {
    diff.mockReturnValue({ getOutput: () => ({ changes: [] }) });
    const findings = resolveComparisonEngine(process.cwd()).compare(
      senderBundle({ type: 'string', enum: ['open'] }, beforeFormat),
      senderBundle({ type: 'string', enum: ['open', 'closed'] }, afterFormat),
      { mode: 'enforce', unclassified: 'error' },
    );

    expect(findings).toMatchObject([
      {
        classification: 'breaking',
        action: 'fail',
        operation: 'sendOrder',
        direction: 'send',
        schemaPath: '/enum',
        analyzer: { name: 'builtin', version: '1', dialect },
      },
    ]);
  },
);

it('reports a declared dialect change even when the schema itself is unchanged', () => {
  const beforeFormat = 'application/vnd.aai.asyncapi+json;version=3.0.0';
  const afterFormat = 'application/schema+json;version=draft-07';
  const path = '/channels/orders/messages/order/payload/schemaFormat';
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [
        {
          path,
          action: 'edit',
          type: 'unclassified',
          before: beforeFormat,
          after: afterFormat,
        },
      ],
    }),
  });
  const schema = { type: 'string' };
  const findings = resolveComparisonEngine(process.cwd()).compare(
    senderBundle(schema, beforeFormat),
    senderBundle(schema, afterFormat),
    { mode: 'enforce', unclassified: 'warn' },
  );

  expect(findings).toMatchObject([
    {
      classification: 'unclassified',
      action: 'warn',
      operation: 'sendOrder',
      direction: 'send',
      ruleId: 'payload-dialect-changed',
      schemaFormats: {
        before: { mediaType: beforeFormat, dialect: 'asyncapi-3.0.0' },
        after: { mediaType: afterFormat, dialect: 'json-schema-draft-07' },
      },
      message: expect.stringMatching(/different schema dialects/i),
    },
  ]);
  expect(findings[0].analyzer).toBeUndefined();
});

it('retains a recursive review and an independent type break when native evidence must serialize', () => {
  const recursive = {
    type: 'object',
    properties: {} as Record<string, unknown>,
  };
  recursive.properties.children = { type: 'array', items: recursive };
  const saved = senderBundle({
    type: 'object',
    properties: {
      children: {
        type: 'array',
        items: { $ref: '#/channels/orders/messages/order/payload' },
      },
    },
  });
  const before = { ...saved, document: structuredClone(saved.document) };
  before.document.channels.orders.messages.order.payload = recursive;
  const after = senderBundle({
    type: 'object',
    properties: { children: { type: 'array', items: { type: 'object' } } },
  });
  Object.assign(before.document.channels.orders.messages, {
    independent: { payload: { type: 'string' } },
  });
  Object.assign(after.document.channels.orders.messages, {
    independent: { payload: { type: 'integer' } },
  });
  const path =
    '/channels/orders/messages/order/payload/properties/children/items';
  diff.mockImplementation((baseline, revision) => ({
    getOutput: () => ({
      changes: JSON.parse(
        JSON.stringify([
          {
            path,
            type: 'unclassified',
            action: 'edit',
            before:
              baseline.channels.orders.messages.order.payload.properties
                .children.items,
            after:
              revision.channels.orders.messages.order.payload.properties
                .children.items,
          },
        ]),
      ),
    }),
  }));

  const findings = resolveComparisonEngine(process.cwd()).compare(
    before,
    after,
    { mode: 'enforce', unclassified: 'warn' },
  );

  expect(findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        classification: 'unclassified',
        action: 'warn',
        operation: 'sendOrder',
        messageName: 'order',
        direction: 'send',
        schemaPath: '/properties/children/items',
        ruleId: 'payload-schema-recursive',
        message: expect.stringMatching(/recursive reference/i),
      }),
      expect.objectContaining({
        classification: 'breaking',
        action: 'fail',
        operation: 'sendOrder',
        messageName: 'independent',
        schemaPath: '/type',
      }),
    ]),
  );
});

it('treats an explicit equivalent default as compatible and preserves native-only results', () => {
  const prefix = '/channels/orders/messages/order/payload';
  const schema = { type: 'string', enum: ['open'] };
  const format = 'application/vnd.aai.asyncapi;version=3.0.0';
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [
        {
          path: prefix + '/type',
          action: 'remove',
          type: 'unclassified',
          before: 'string',
        },
        {
          path: prefix + '/enum',
          action: 'remove',
          type: 'unclassified',
          before: ['open'],
        },
        {
          path: prefix + '/schemaFormat',
          action: 'add',
          type: 'unclassified',
          after: format,
        },
        {
          path: prefix + '/schema',
          action: 'add',
          type: 'unclassified',
          after: schema,
        },
      ],
    }),
  });
  const engine = resolveComparisonEngine(process.cwd());
  const before = senderBundle(schema);
  const after = senderBundle(schema, format);
  const policy = { mode: 'enforce', unclassified: 'error' } as const;

  const active = engine.compare(before, after, policy);
  expect(active).toMatchObject([
    {
      classification: 'non-breaking',
      action: 'pass',
      operation: 'sendOrder',
      analyzer: { name: 'builtin', version: '1', dialect: 'asyncapi-3.0.0' },
    },
  ]);
  expect(engine.compare(before, after, policy, undefined, null)).toMatchObject(
    ['/type', '/enum', '/schemaFormat', '/schema'].map((suffix) => ({
      action: 'fail',
      classificationSource: 'native',
      location: prefix + suffix,
    })),
  );
});

it('attributes valid changes in an unsupported string payload format', () => {
  const format = 'application/vnd.google.protobuf;version=3';
  const path = '/channels/orders/messages/order/payload/schema';
  const beforeSchema = 'message Order { string id = 1; }';
  const afterSchema = 'message Order { string id = 1; string note = 2; }';
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [
        {
          path,
          action: 'edit',
          type: 'unclassified',
          before: beforeSchema,
          after: afterSchema,
        },
      ],
    }),
  });

  const findings = resolveComparisonEngine(process.cwd()).compare(
    senderBundle(beforeSchema, format),
    senderBundle(afterSchema, format),
    { mode: 'enforce', unclassified: 'warn' },
  );

  expect(findings).toMatchObject([
    {
      classification: 'unclassified',
      action: 'warn',
      operation: 'sendOrder',
      messageName: 'order',
      direction: 'send',
      ruleId: 'payload-format-unsupported',
      schemaFormats: {
        before: { mediaType: format },
        after: { mediaType: format },
      },
      message: expect.stringContaining(format),
    },
  ]);
  expect(findings[0].analyzer).toBeUndefined();
});

it('requires review for a changed header with lost message reference provenance', () => {
  function flattened(pattern: string) {
    const headers = {
      type: 'object',
      properties: { tenant: { type: 'string', pattern } },
    };
    const message = { headers, payload: { type: 'string' } };
    const channel = {
      address: 'orders',
      messages: { first: message, second: message },
    };
    const document = {
      channels: { orders: channel },
      operations: {
        receive: { action: 'receive', channel, messages: [message] },
      },
    };
    return {
      document,
      references: JSON.parse(JSON.stringify(document)),
      text: JSON.stringify(document),
    };
  }
  const path =
    '/channels/orders/messages/first/headers/properties/tenant/pattern';
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [{ path, type: 'unclassified', action: 'edit' }],
    }),
  });

  const { findings } = resolveComparisonEngine(
    process.cwd(),
  ).compareWithPreview(flattened('^a'), flattened('^b'), {
    mode: 'enforce',
    unclassified: 'error',
  });

  expect(findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'receive',
        location: '/channels/orders/messages/first/headers',
        classification: 'unclassified',
        semanticResult: 'unknown',
        action: 'fail',
      }),
    ]),
  );
  expect(findings.every(({ direction }) => direction === undefined)).toBe(true);
});
