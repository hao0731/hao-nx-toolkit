import { expect, it } from 'vitest';
import {
  builtinPayloadAnalyzer,
  type PayloadAnalyzer,
} from './payload-analyzer';
import {
  reconcilePayloadEdits as reconcile,
  type NativePayloadEdit,
} from './payload-reconcile';

function reconcilePayloadEdits(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  edits: NativePayloadEdit[],
  analyzer: PayloadAnalyzer,
  references = { before, after },
) {
  return reconcile(before, after, edits, analyzer, references);
}

function sharedDocument(values: string[]) {
  const payload = { type: 'string', enum: values };
  const message = { payload };
  const other = { payload: { type: 'boolean' } };
  const channel = { address: 'events', messages: { message, other } };
  return {
    channels: { events: channel },
    operations: {
      publish: { action: 'send', channel, messages: [message] },
      consume: { action: 'receive', channel },
      skip: { action: 'send', channel, messages: [other] },
    },
    components: { schemas: { Shared: payload } },
  };
}

const edits: NativePayloadEdit[] = [
  '/components/schemas/Shared/enum/1',
  '/channels/events/messages/message/payload/enum/1',
  '/operations/publish/messages/0/payload/enum/1',
  '/operations/consume/channel/messages/message/payload/enum/1',
  '/operations/skip/channel/messages/message/payload/enum/1',
].map((path) => ({
  path,
  type: 'unclassified',
  action: 'add',
  after: 'b',
  isArrayIndex: true,
}));

it('reconciles original alias paths into a result for each selected operation', () => {
  expect(
    reconcilePayloadEdits(
      sharedDocument(['a']),
      sharedDocument(['a', 'b']),
      edits,
      builtinPayloadAnalyzer,
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'publish',
        direction: 'send',
        classification: 'breaking',
        nativeEdits: edits,
      }),
      expect.objectContaining({
        operation: 'consume',
        direction: 'receive',
        classification: 'non-breaking',
        nativeEdits: edits,
      }),
    ]),
  );
  expect(
    reconcilePayloadEdits(
      sharedDocument(['a']),
      sharedDocument(['a', 'b']),
      edits,
      builtinPayloadAnalyzer,
    ),
  ).toHaveLength(2);
});

it('keeps a definitive override for a shared edit and preserves unrelated native decisions', () => {
  const address: NativePayloadEdit = {
    path: '/channels/events/address',
    type: 'breaking',
    action: 'edit',
    before: 'old',
    after: 'new',
  };
  const explicit = edits.map((edit) =>
    edit.path.startsWith('/channels/')
      ? { ...edit, override: 'unclassified' as const }
      : edit,
  );
  expect(
    reconcilePayloadEdits(
      sharedDocument(['a']),
      sharedDocument(['a', 'b']),
      [...explicit, address],
      builtinPayloadAnalyzer,
    ),
  ).toEqual([
    expect.objectContaining({
      classification: 'breaking',
      classificationSource: 'native',
      native: address,
    }),
    ...['publish', 'consume'].map((operation) =>
      expect.objectContaining({
        operation,
        classification: 'unclassified',
        classificationSource: 'override',
        nativeEdits: explicit,
      }),
    ),
  ]);
});

it('covers native paths of nested referenced schemas without suppressing their use in headers', () => {
  function document(type: string) {
    const id = { type };
    const payload = { type: 'object', properties: { id } };
    const message = {
      payload,
      headers: payload,
    };
    const channel = { address: 'events', messages: { message } };
    return {
      channels: { events: channel },
      operations: { publish: { action: 'send', channel } },
      components: { schemas: { Id: id } },
    };
  }
  const paths: NativePayloadEdit[] = [
    '/channels/events/messages/message/payload/properties/id/type',
    '/components/schemas/Id/type',
    '/channels/events/messages/message/headers/properties/id/type',
  ].map((path) => ({
    path,
    type: 'unclassified',
    action: 'edit',
    before: 'string',
    after: 'integer',
  }));
  expect(
    reconcilePayloadEdits(
      document('string'),
      document('integer'),
      paths,
      builtinPayloadAnalyzer,
    ),
  ).toEqual([
    expect.objectContaining({
      classification: 'unclassified',
      native: paths[2],
    }),
    expect.objectContaining({
      classification: 'breaking',
      nativeEdits: paths.slice(0, 2),
    }),
  ]);
});

it('keeps a nested edit under a non-string enum for review alongside a separate break', () => {
  function document(itemType: string, independentType: string) {
    const messages = {
      constrained: {
        payload: { type: 'array', enum: [[1]], items: { type: itemType } },
      },
      independent: { payload: { type: independentType } },
    };
    const channel = { address: 'events', messages };
    return {
      channels: { events: channel },
      operations: { consume: { action: 'receive', channel } },
    };
  }
  const items: NativePayloadEdit = {
    path: '/channels/events/messages/constrained/payload/items/type',
    type: 'unclassified',
    action: 'edit',
    before: 'number',
    after: 'integer',
  };
  const independent: NativePayloadEdit = {
    path: '/channels/events/messages/independent/payload/type',
    type: 'unclassified',
    action: 'edit',
    before: 'string',
    after: 'integer',
  };
  expect(
    reconcilePayloadEdits(
      document('number', 'string'),
      document('integer', 'integer'),
      [items, independent],
      builtinPayloadAnalyzer,
    ),
  ).toEqual([
    expect.objectContaining({
      classification: 'unclassified',
      classificationSource: 'payload-analyzer',
      operation: 'consume',
      schemaPath: '/items/type',
      semanticResult: 'unknown',
      native: items,
    }),
    expect.objectContaining({
      classification: 'breaking',
      classificationSource: 'payload-analyzer',
      nativeEdits: [independent],
      direction: 'receive',
    }),
  ]);
});

it('retains native properties-map evidence for each declared property result', () => {
  function document(payload: Record<string, unknown>) {
    const channel = { messages: { message: { payload } } };
    return {
      channels: { events: channel },
      operations: { publish: { action: 'send', channel } },
    };
  }
  const properties = {
    note: { type: 'string' },
    other: { oneOf: [{ type: 'integer' }] },
  };
  const edit: NativePayloadEdit = {
    path: '/channels/events/messages/message/payload/properties',
    type: 'unclassified',
    action: 'add',
    after: properties,
  };
  expect(
    reconcilePayloadEdits(
      document({ type: 'object' }),
      document({ type: 'object', properties }),
      [edit],
      builtinPayloadAnalyzer,
    ),
  ).toEqual([
    expect.objectContaining({
      schemaPath: '/properties/note',
      classification: 'non-breaking',
      nativeEdits: [edit],
    }),
    expect.objectContaining({
      schemaPath: '/properties/other',
      classification: 'unclassified',
      nativeEdits: [edit],
    }),
  ]);
});

it.each([
  [false, 'send', 'non-breaking'],
  [false, 'receive', 'non-breaking'],
  [true, 'send', 'breaking'],
  [true, 'receive', 'non-breaking'],
] as const)(
  'classifies adding an optional object with additionalProperties=%s to a closed payload (%s)',
  (additionalProperties, direction, classification) => {
    function document(payload: Record<string, unknown>) {
      const channel = { messages: { message: { payload } } };
      return {
        channels: { events: channel },
        operations: { events: { action: direction, channel } },
      };
    }
    const payload = { type: 'object', additionalProperties: false };
    const properties = {
      note: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['other'],
        additionalProperties,
      },
    };
    const edit: NativePayloadEdit = {
      path: '/channels/events/messages/message/payload/properties',
      type: 'unclassified',
      action: 'add',
      after: properties,
    };
    expect(
      reconcilePayloadEdits(
        document(payload),
        document({ ...payload, properties }),
        [edit],
        builtinPayloadAnalyzer,
      ),
    ).toEqual([
      expect.objectContaining({
        direction,
        classification,
        classificationSource: 'payload-analyzer',
        nativeEdits: [edit],
      }),
    ]);
  },
);

it('accepts a replacement implementing the same schema and direction contract', () => {
  const replacement = {
    name: 'fixture',
    version: '2',
    analyze(input: Parameters<typeof builtinPayloadAnalyzer.analyze>[0]) {
      expect(input.before).toEqual({ type: 'string', enum: ['a'] });
      expect(input.after).toEqual({ type: 'string', enum: ['a', 'b'] });
      return [
        {
          path: '/enum',
          coveredPaths: ['/enum'],
          reason: 'The fixture establishes compatibility from its enum sets.',
          ruleId: 'fixture-enum',
          result:
            input.direction === 'send'
              ? ('incompatible' as const)
              : ('compatible' as const),
        },
      ];
    },
  };
  const before = sharedDocument(['a']);
  const after = sharedDocument(['a', 'b']);
  const results = reconcilePayloadEdits(before, after, edits, replacement);
  expect(results).toEqual([
    expect.objectContaining({
      operation: 'publish',
      classification: 'breaking',
      analyzer: { name: 'fixture', version: '2' },
    }),
    expect.objectContaining({
      operation: 'consume',
      classification: 'non-breaking',
      analyzer: { name: 'fixture', version: '2' },
    }),
  ]);
  expect(() =>
    reconcilePayloadEdits(before, after, edits, {
      ...replacement,
      analyze() {
        throw new Error('The analyzer failed');
      },
    }),
  ).toThrow('The analyzer failed');
});

it('retains review when a selected message or operation direction is ambiguous', () => {
  const native = edits.find(({ path }) => path.startsWith('/channels/'));
  expect(native).toBeDefined();
  if (!native) throw new Error('Expected channel edit fixture.');
  const cases = [
    (value: ReturnType<typeof sharedDocument>) => {
      value.operations.publish.action = 'unknown';
    },
    (value: ReturnType<typeof sharedDocument>) => {
      Object.assign(value.channels.events.messages, {
        alias: value.channels.events.messages.message,
      });
    },
  ];
  for (const makeUncertain of cases) {
    const revisions = [['a'], ['a', 'b']].map((values) => {
      const value = sharedDocument(values);
      makeUncertain(value);
      return { ...value, operations: { publish: value.operations.publish } };
    });
    expect(
      reconcilePayloadEdits(
        revisions[0],
        revisions[1],
        [native],
        builtinPayloadAnalyzer,
      ),
    ).toEqual([
      expect.objectContaining({ native, classification: 'unclassified' }),
    ]);
  }
});

it.each([
  builtinPayloadAnalyzer,
  { name: 'fixture', version: '2', analyze: () => [] },
])(
  'treats anonymous schema renumbering as compatible with $name while preserving material edits and overrides',
  (analyzer) => {
    const id = 'x-parser-schema-id';
    const anonymous = (number: number) => `<anonymous-schema-${number}>`;
    function revision(offset: number) {
      const channel = {
        messages: {
          other: {
            payload: {
              [id]: anonymous(1 + offset),
              type: 'object',
              properties: { [id]: { type: offset ? 'integer' : 'string' } },
              oneOf: [{ type: 'object', [id]: anonymous(2 + offset) }],
              examples: [{ [id]: anonymous(3 + offset) }],
            },
          },
        },
      };
      return {
        channels: { events: channel },
        operations: { publish: { action: 'send', channel, messages: [] } },
        components: {
          schemas: {
            Spare: {
              type: 'object',
              properties: {
                nested: { type: 'string', [id]: anonymous(4 + offset) },
              },
            },
          },
        },
      };
    }
    const unselected = '/channels/events/messages/other/payload';
    const renumberings: NativePayloadEdit[] = [
      unselected + '/' + id,
      unselected + '/oneOf/0/' + id,
      unselected + '/examples/0/' + id,
      '/components/schemas/Spare/properties/nested/' + id,
    ].map((path, index) => ({
      path,
      type: 'unclassified',
      action: 'edit',
      before: anonymous(1 + index),
      after: anonymous(2 + index),
    }));
    const override: NativePayloadEdit = {
      ...renumberings[0],
      path: '/operations/publish/channel/messages/other/payload/' + id,
      override: 'unclassified',
    };
    const dataEdit: NativePayloadEdit = {
      path: unselected + '/properties/' + id + '/type',
      type: 'unclassified',
      action: 'edit',
      before: 'string',
      after: 'integer',
    };
    const results = reconcilePayloadEdits(
      revision(0),
      revision(1),
      [...renumberings, override, dataEdit],
      analyzer,
    );
    expect(
      results.map(({ native, classification, classificationSource }) => ({
        path: native?.path,
        classification,
        classificationSource,
      })),
    ).toEqual([
      {
        path: renumberings[0].path,
        classification: 'non-breaking',
        classificationSource: 'payload-analyzer',
      },
      {
        path: renumberings[1].path,
        classification: 'non-breaking',
        classificationSource: 'payload-analyzer',
      },
      {
        path: renumberings[2].path,
        classification: 'unclassified',
        classificationSource: 'native',
      },
      {
        path: renumberings[3].path,
        classification: 'non-breaking',
        classificationSource: 'payload-analyzer',
      },
      {
        path: override.path,
        classification: 'unclassified',
        classificationSource: 'override',
      },
      {
        path: dataEdit.path,
        classification: 'unclassified',
        classificationSource: 'native',
      },
    ]);
  },
);

it('accepts schema ID renumbering at reply and Kafka key aliases shared by both revisions', () => {
  function document(id: string, shareExtension: boolean) {
    const payload = { type: 'string', 'x-parser-schema-id': id };
    const message = {
      payload,
      bindings: {
        kafka: {
          key: payload,
          'x-unrelated': shareExtension ? payload : { ...payload },
        },
      },
    };
    const channel = { messages: { answered: message } };
    const reply = { channel, messages: [message] };
    return {
      channels: { answers: channel },
      operations: {
        publish: { action: 'send', channel, messages: [], reply },
      },
      components: { replies: { Response: reply } },
    };
  }
  const renumberings: NativePayloadEdit[] = [
    '/operations/publish/reply/messages/0/payload/x-parser-schema-id',
    '/operations/publish/reply/channel/messages/answered/payload/x-parser-schema-id',
    '/channels/answers/messages/answered/payload/x-parser-schema-id',
    '/components/replies/Response/messages/0/payload/x-parser-schema-id',
    '/channels/answers/messages/answered/bindings/kafka/key/x-parser-schema-id',
  ].map((path) => ({
    path,
    type: 'unclassified',
    action: 'edit',
    before: '<anonymous-schema-1>',
    after: '<anonymous-schema-2>',
  }));
  const singleRevisionAlias: NativePayloadEdit = {
    ...renumberings[0],
    path: '/channels/answers/messages/answered/bindings/kafka/x-unrelated/x-parser-schema-id',
  };
  expect(
    reconcilePayloadEdits(
      document('<anonymous-schema-1>', true),
      document('<anonymous-schema-2>', false),
      [...renumberings, singleRevisionAlias],
      builtinPayloadAnalyzer,
    ),
  ).toEqual([
    ...renumberings.map((edit) =>
      expect.objectContaining({
        classification: 'non-breaking',
        ruleId: 'parser-schema-id-renumbered',
        native: edit,
      }),
    ),
    expect.objectContaining({
      classification: 'unclassified',
      classificationSource: 'native',
      native: singleRevisionAlias,
    }),
  ]);
});

it('accepts renumbered schema IDs in component trait headers and their aliases', () => {
  function document(id: string) {
    const trait = {
      headers: {
        type: 'object',
        properties: { trace: { type: 'string', 'x-parser-schema-id': id } },
      },
    };
    return {
      channels: { events: { messages: { message: { traits: [trait] } } } },
      components: { messageTraits: { Trace: trait } },
    };
  }
  const edits: NativePayloadEdit[] = [
    '/components/messageTraits/Trace/headers/properties/trace/x-parser-schema-id',
    '/channels/events/messages/message/traits/0/headers/properties/trace/x-parser-schema-id',
  ].map((path) => ({
    path,
    type: 'unclassified',
    action: 'edit',
    before: '<anonymous-schema-1>',
    after: '<anonymous-schema-2>',
  }));
  expect(
    reconcilePayloadEdits(
      document('<anonymous-schema-1>'),
      document('<anonymous-schema-2>'),
      edits,
      builtinPayloadAnalyzer,
    ),
  ).toEqual(
    edits.map((edit) =>
      expect.objectContaining({
        classification: 'non-breaking',
        ruleId: 'parser-schema-id-renumbered',
        native: edit,
      }),
    ),
  );
});

function mixedChannelDocument(type: string) {
  const payload = { type };
  const orders = { messages: { done: { payload } } };
  const publicEvents = { messages: { emit: { payload } } };
  return {
    channels: { orders, public: publicEvents },
    operations: {
      consume: { action: 'receive', channel: orders },
      publish: { action: 'send', channel: publicEvents },
    },
    components: { schemas: { Body: payload } },
  };
}

const ref = (path: string) => ({ $ref: '#' + path });

function typeEdit(path: string): NativePayloadEdit {
  return {
    path,
    type: 'unclassified',
    action: 'edit',
    before: 'string',
    after: 'integer',
  };
}

it('keeps an explicit operation selection override local when message aliases share an identity', () => {
  const consume = '/operations/consume/messages/0/payload/type';
  const emit = '/channels/events/messages/emit/payload/type';
  const alias = '/components/messages/Alias/payload/type';
  const original = '/components/messages/Original/payload/type';
  function document(type: string, raw = false) {
    const message = { payload: { type } };
    const channel = {
      messages: {
        'done/~': raw ? ref('/components/messages/Alias') : message,
        emit: raw ? ref('/components/messages/Original') : message,
      },
    };
    return {
      channels: { events: channel },
      operations: {
        consume: {
          action: 'receive',
          channel: raw ? ref('/channels/events') : channel,
          messages: [raw ? ref('/channels/events/messages/done~1~0') : message],
        },
        emit: {
          action: 'send',
          channel: raw ? ref('/channels/events') : channel,
          messages: [raw ? ref('/channels/events/messages/emit') : message],
        },
      },
      components: {
        messages: {
          Alias: raw ? ref('/components/messages/Original') : message,
          Original: message,
        },
      },
    };
  }

  const localOverride: NativePayloadEdit = {
    ...typeEdit(consume),
    override: 'non-breaking',
  };
  const native = [
    localOverride,
    typeEdit('/channels/events/messages/done~1~0/payload/type'),
    typeEdit(emit),
    typeEdit(alias),
    typeEdit(original),
  ];
  expect(
    reconcilePayloadEdits(
      document('string'),
      document('integer'),
      native,
      builtinPayloadAnalyzer,
      { before: document('string', true), after: document('integer', true) },
    ),
  ).toEqual([
    expect.objectContaining({
      classification: 'non-breaking',
      classificationSource: 'override',
      native: localOverride,
      nativeEdits: native,
    }),
    expect.objectContaining({
      operation: 'emit',
      direction: 'send',
      messageName: 'emit',
      classification: 'breaking',
      classificationSource: 'payload-analyzer',
      native: typeEdit(emit),
      nativeEdits: native,
    }),
  ]);
});

it('keeps a channel alias override local when two operations share a channel identity', () => {
  const privatePath = '/channels/private~1~0';
  const publicPath = '/channels/public';
  const suffix = '/messages/event/payload/type';
  function document(type: string, raw = false) {
    const channel = { messages: { event: { payload: { type } } } };
    const consume = {
      action: 'receive',
      channel: raw ? ref(privatePath) : channel,
    };
    return {
      channels: {
        'private/~': raw ? ref('/components/channels/Alias') : channel,
        public: raw ? ref('/components/channels/Original') : channel,
      },
      operations: {
        consume: raw ? ref('/components/operations/Consume') : consume,
        emit: {
          action: 'send',
          channel: raw ? ref(publicPath) : channel,
          messages: [
            raw ? ref(publicPath + '/messages/event') : channel.messages.event,
          ],
        },
      },
      components: {
        channels: {
          Alias: raw ? ref('/components/channels/Original') : channel,
          Original: channel,
        },
        operations: { Consume: consume },
      },
    };
  }

  const localOverride: NativePayloadEdit = {
    ...typeEdit(privatePath + suffix),
    override: 'non-breaking',
  };
  const publicEdit = typeEdit(publicPath + suffix);
  const native = [
    localOverride,
    publicEdit,
    typeEdit('/components/channels/Original' + suffix),
    typeEdit('/operations/emit/messages/0/payload/type'),
  ];
  expect(
    reconcilePayloadEdits(
      document('string'),
      document('integer'),
      native,
      builtinPayloadAnalyzer,
      { before: document('string', true), after: document('integer', true) },
    ),
  ).toEqual([
    expect.objectContaining({
      classification: 'non-breaking',
      classificationSource: 'override',
      native: localOverride,
      nativeEdits: native,
    }),
    expect.objectContaining({
      operation: 'emit',
      direction: 'send',
      messageName: 'event',
      classification: 'breaking',
      classificationSource: 'payload-analyzer',
      native: publicEdit,
      nativeEdits: native,
    }),
  ]);
});

it('keeps a channel override local to its use of a shared schema', () => {
  const orders: NativePayloadEdit = {
    ...typeEdit('/channels/orders/messages/done/payload/type'),
    override: 'non-breaking',
  };
  const publicEvent = typeEdit('/channels/public/messages/emit/payload/type');
  const shared = typeEdit('/components/schemas/Body/type');
  const native = [orders, publicEvent, shared];
  expect(
    reconcilePayloadEdits(
      mixedChannelDocument('string'),
      mixedChannelDocument('integer'),
      native,
      builtinPayloadAnalyzer,
    ),
  ).toEqual([
    expect.objectContaining({
      classification: 'non-breaking',
      classificationSource: 'override',
      native: orders,
      nativeEdits: native,
    }),
    expect.objectContaining({
      classification: 'breaking',
      classificationSource: 'payload-analyzer',
      operation: 'publish',
      native: publicEvent,
      nativeEdits: native,
    }),
  ]);
});

function sharedMessagesDocument(type: string) {
  const payload = { type };
  const first = { payload };
  const second = { payload };
  const channel = { messages: { first, second } };
  return {
    channels: { events: channel },
    operations: {
      publish: { action: 'send', channel, messages: [first, second] },
    },
    components: { messages: { First: first, Second: second } },
  };
}

it.each([
  [
    '/operations/publish/messages/0/payload/type',
    '/operations/publish/messages/1/payload/type',
  ],
  [
    '/operations/publish/channel/messages/first/payload/type',
    '/operations/publish/channel/messages/second/payload/type',
  ],
  [
    '/channels/events/messages/first/payload/type',
    '/channels/events/messages/second/payload/type',
  ],
])(
  'keeps an override at %s local to the selected message',
  (firstPath, secondPath) => {
    const first: NativePayloadEdit = {
      ...typeEdit(firstPath),
      override: 'non-breaking',
    };
    const second = typeEdit(secondPath);
    const native = [first, second];
    expect(
      reconcilePayloadEdits(
        sharedMessagesDocument('string'),
        sharedMessagesDocument('integer'),
        native,
        builtinPayloadAnalyzer,
      ),
    ).toEqual([
      expect.objectContaining({
        classification: 'non-breaking',
        classificationSource: 'override',
        native: first,
        nativeEdits: native,
      }),
      expect.objectContaining({
        operation: 'publish',
        messageName: 'second',
        classification: 'breaking',
        native: second,
        nativeEdits: native,
      }),
    ]);
  },
);

it('reconciles a non-breaking component alias with the break for each message sharing its schema', () => {
  const first: NativePayloadEdit = {
    ...typeEdit('/components/messages/First/payload/type'),
    type: 'non-breaking',
  };
  const second = typeEdit('/components/messages/Second/payload/type');
  const native = [first, second];
  const raw = (type: string) => ({
    channels: {
      events: {
        messages: {
          first: ref('/components/messages/First'),
          second: ref('/components/messages/Second'),
        },
      },
    },
    components: sharedMessagesDocument(type).components,
  });
  expect(
    reconcilePayloadEdits(
      sharedMessagesDocument('string'),
      sharedMessagesDocument('integer'),
      native,
      builtinPayloadAnalyzer,
      { before: raw('string'), after: raw('integer') },
    ),
  ).toEqual([
    expect.objectContaining({
      messageName: 'first',
      classification: 'breaking',
      classificationSource: 'payload-analyzer',
      native: first,
      nativeEdits: native,
    }),
    expect.objectContaining({
      operation: 'publish',
      messageName: 'second',
      classification: 'breaking',
      native: second,
      nativeEdits: native,
    }),
  ]);
});

it('chooses each channel’s own native edit as the representative for a shared schema', () => {
  const orders = typeEdit('/channels/orders/messages/done/payload/type');
  const publicEvent = typeEdit('/channels/public/messages/emit/payload/type');
  const shared = typeEdit('/components/schemas/Body/type');
  const native = [orders, publicEvent, shared];
  expect(
    reconcilePayloadEdits(
      mixedChannelDocument('string'),
      mixedChannelDocument('integer'),
      native,
      builtinPayloadAnalyzer,
    ),
  ).toEqual([
    expect.objectContaining({
      classification: 'breaking',
      operation: 'consume',
      native: orders,
      nativeEdits: native,
    }),
    expect.objectContaining({
      classification: 'breaking',
      operation: 'publish',
      native: publicEvent,
      nativeEdits: native,
    }),
  ]);
});

it('honors an override on a shared schema across both channels', () => {
  const shared: NativePayloadEdit = {
    ...typeEdit('/components/schemas/Body/type'),
    override: 'non-breaking',
  };
  const native = [
    typeEdit('/channels/orders/messages/done/payload/type'),
    typeEdit('/channels/public/messages/emit/payload/type'),
    shared,
  ];
  function raw(type: string) {
    const payload = ref('/components/schemas/Body');
    return {
      channels: {
        orders: { messages: { done: { payload } } },
        public: { messages: { emit: { payload } } },
      },
      components: { schemas: { Body: { type } } },
    };
  }
  expect(
    reconcilePayloadEdits(
      mixedChannelDocument('string'),
      mixedChannelDocument('integer'),
      native,
      builtinPayloadAnalyzer,
      { before: raw('string'), after: raw('integer') },
    ),
  ).toEqual([
    ...['consume', 'publish'].map((operation) =>
      expect.objectContaining({
        operation,
        classification: 'non-breaking',
        classificationSource: 'override',
        native: shared,
        nativeEdits: native,
      }),
    ),
  ]);
});

it('scopes a nested override to each occurrence of its component schema', () => {
  function document(type: string) {
    const Id = { type };
    const Done = { type: 'object', properties: { orderId: Id } };
    const Emit = { type: 'object', properties: { eventId: Id } };
    const wrapper = {
      type: 'object',
      properties: {
        first: Done,
        list: { type: 'array', items: Done },
        backup: Id,
      },
    };
    const orders = { messages: { done: { payload: wrapper } } };
    const publicEvents = { messages: { emit: { payload: Emit } } };
    return {
      channels: { orders, public: publicEvents },
      operations: {
        publish: { action: 'receive', channel: orders },
        emit: { action: 'send', channel: publicEvents },
      },
      components: { schemas: { Done, Emit, Id } },
    };
  }

  function raw(type: string) {
    const Id = ref('/components/schemas/Id');
    const Done = ref('/components/schemas/Done');
    return {
      channels: {
        orders: {
          messages: { done: { payload: ref('/components/schemas/Wrapper') } },
        },
        public: {
          messages: { emit: { payload: ref('/components/schemas/Emit') } },
        },
      },
      components: {
        schemas: {
          Id: { type },
          Done: { properties: { orderId: Id } },
          Emit: { properties: { eventId: Id } },
          Wrapper: {
            properties: {
              first: Done,
              list: { items: Done },
              backup: Id,
            },
          },
        },
      },
    };
  }

  const nested: NativePayloadEdit = {
    ...typeEdit('/components/schemas/Done/properties/orderId/type'),
    override: 'non-breaking',
  };
  const backup = typeEdit(
    '/channels/orders/messages/done/payload/properties/backup/type',
  );
  const eventId = typeEdit(
    '/channels/public/messages/emit/payload/properties/eventId/type',
  );
  const native = [
    nested,
    backup,
    eventId,
    typeEdit('/components/schemas/Id/type'),
    typeEdit(
      '/channels/orders/messages/done/payload/properties/first/properties/orderId/type',
    ),
    typeEdit(
      '/channels/orders/messages/done/payload/properties/list/items/properties/orderId/type',
    ),
  ];
  expect(
    reconcilePayloadEdits(
      document('string'),
      document('integer'),
      native,
      builtinPayloadAnalyzer,
      { before: raw('string'), after: raw('integer') },
    ),
  ).toEqual([
    ...[
      '/properties/first/properties/orderId/type',
      '/properties/list/items/properties/orderId/type',
    ].map((schemaPath) =>
      expect.objectContaining({
        classification: 'non-breaking',
        classificationSource: 'override',
        operation: 'publish',
        schemaPath,
        native: nested,
      }),
    ),
    expect.objectContaining({
      classification: 'breaking',
      classificationSource: 'payload-analyzer',
      operation: 'publish',
      schemaPath: '/properties/backup/type',
      native: backup,
    }),
    expect.objectContaining({
      classification: 'breaking',
      classificationSource: 'payload-analyzer',
      operation: 'emit',
      schemaPath: '/properties/eventId/type',
      native: eventId,
    }),
  ]);
});

it('maintains both directional findings when a revision stops using an overridden schema alias', () => {
  const before = mixedChannelDocument('string');
  const after = mixedChannelDocument('integer');
  function raw(type: string, ordersTarget: string) {
    return {
      channels: {
        orders: { messages: { done: { payload: ref(ordersTarget) } } },
        public: {
          messages: { emit: { payload: ref('/components/schemas/Body') } },
        },
      },
      components: {
        schemas: {
          Body: { type },
          Alias: ref('/components/schemas/Body'),
        },
      },
    };
  }
  const override: NativePayloadEdit = {
    ...typeEdit('/components/schemas/Alias/type'),
    override: 'non-breaking',
  };
  const orders = typeEdit('/channels/orders/messages/done/payload/type');
  const publicEvents = typeEdit('/channels/public/messages/emit/payload/type');
  expect(
    reconcilePayloadEdits(
      before,
      after,
      [override, orders, publicEvents],
      builtinPayloadAnalyzer,
      {
        before: raw('string', '/components/schemas/Alias'),
        after: raw('integer', '/components/schemas/Body'),
      },
    ),
  ).toEqual([
    expect.objectContaining({
      classificationSource: 'override',
      native: override,
    }),
    expect.objectContaining({
      operation: 'consume',
      direction: 'receive',
      classification: 'breaking',
      native: orders,
    }),
    expect.objectContaining({
      operation: 'publish',
      direction: 'send',
      classification: 'breaking',
      native: publicEvents,
    }),
  ]);
});

it('reconciles the definition and all payload aliases of a nested message enum gain', () => {
  function document(values: string[], raw = false) {
    const status = { type: 'string', enum: values };
    const source = '/components/messages/Done/payload';
    const message = {
      payload: {
        type: 'object',
        properties: { status: raw ? ref(source) : status },
      },
    };
    const channel = { messages: { message } };
    return {
      channels: { events: channel },
      operations: {
        consume: {
          action: 'receive',
          channel: raw ? ref('/channels/events') : channel,
          messages: [raw ? ref('/channels/events/messages/message') : message],
        },
      },
      components: { messages: { Done: { payload: status } } },
    };
  }

  const native: NativePayloadEdit[] = [
    '/components/messages/Done/payload',
    '/channels/events/messages/message/payload/properties/status',
    '/operations/consume/messages/0/payload/properties/status',
    '/operations/consume/channel/messages/message/payload/properties/status',
  ].map((path) => ({
    path: path + '/enum/1',
    type: 'unclassified',
    action: 'add',
    after: 'b',
    isArrayIndex: true,
  }));
  expect(
    reconcilePayloadEdits(
      document(['a']),
      document(['a', 'b']),
      native,
      builtinPayloadAnalyzer,
      { before: document(['a'], true), after: document(['a', 'b'], true) },
    ),
  ).toEqual([
    expect.objectContaining({
      operation: 'consume',
      classification: 'non-breaking',
      nativeEdits: native,
    }),
  ]);
});

it('applies an inline definition override to its sibling references without classifying headers', () => {
  const message = '/channels/events/messages/message';
  const original = message + '/payload/properties/original';
  function document(type: string, raw = false) {
    const field = { type };
    const alias = raw ? ref(original) : field;
    const channel = {
      messages: {
        message: {
          payload: {
            type: 'object',
            properties: {
              original: field,
              copy: alias,
              list: { type: 'array', items: alias },
              description: { type },
            },
          },
          headers: { type: 'object', properties: { field: alias } },
        },
      },
    };
    return {
      channels: { events: channel },
      operations: {
        consume: {
          action: 'receive',
          channel: raw ? ref('/channels/events') : channel,
        },
      },
    };
  }

  const definition = {
    ...typeEdit(original + '/type'),
    override: 'unclassified' as const,
  };
  const aliases = [
    message + '/payload/properties/copy/type',
    message + '/payload/properties/list/items/type',
  ].map(typeEdit);
  const header = typeEdit(message + '/headers/properties/field/type');
  const description = typeEdit(
    message + '/payload/properties/description/type',
  );

  expect(
    reconcilePayloadEdits(
      document('string'),
      document('integer'),
      [definition, ...aliases, header, description],
      builtinPayloadAnalyzer,
      { before: document('string', true), after: document('integer', true) },
    ),
  ).toEqual([
    expect.objectContaining({
      classification: 'unclassified',
      classificationSource: 'native',
      native: header,
    }),
    ...[
      '/properties/original/type',
      '/properties/copy/type',
      '/properties/list/items/type',
    ].map((schemaPath) =>
      expect.objectContaining({
        classification: 'unclassified',
        classificationSource: 'override',
        operation: 'consume',
        schemaPath,
        native: definition,
        nativeEdits: [definition, ...aliases],
      }),
    ),
    expect.objectContaining({
      classification: 'breaking',
      classificationSource: 'payload-analyzer',
      operation: 'consume',
      schemaPath: '/properties/description/type',
      native: description,
    }),
  ]);
});

it('honors an explicit definition pointer outside standard schema locations', () => {
  const source = '/x-types/Status';
  const alias = '/x-types/Alias';
  function document(type: string, raw = false) {
    const status = { type };
    const channel = {
      messages: {
        message: {
          payload: {
            type: 'object',
            properties: { status: raw ? ref(alias) : status },
          },
        },
      },
    };
    return {
      channels: { events: channel },
      operations: {
        emit: {
          action: 'send',
          channel: raw ? ref('/channels/events') : channel,
        },
      },
      'x-types': {
        Status: status,
        Alias: raw ? ref(source) : status,
        Example: raw ? { type } : status,
      },
    };
  }

  const definition = {
    ...typeEdit(source + '/type'),
    override: 'non-breaking' as const,
  };
  const native = [
    definition,
    typeEdit(alias + '/type'),
    typeEdit(
      '/channels/events/messages/message/payload/properties/status/type',
    ),
  ];
  const example = typeEdit('/x-types/Example/type');
  expect(
    reconcilePayloadEdits(
      document('string'),
      document('integer'),
      [...native, example],
      builtinPayloadAnalyzer,
      { before: document('string', true), after: document('integer', true) },
    ),
  ).toEqual([
    expect.objectContaining({
      classification: 'unclassified',
      classificationSource: 'native',
      native: example,
    }),
    expect.objectContaining({
      classification: 'non-breaking',
      classificationSource: 'override',
      native: definition,
      nativeEdits: native,
    }),
  ]);
});
