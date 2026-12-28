import { expect, it } from 'vitest';
import { builtinPayloadAnalyzer } from './payload-analyzer';
import {
  reconcilePayloadEdits,
  type NativePayloadEdit,
} from './payload-reconcile';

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
      classification: 'unclassified',
      classificationSource: 'override',
      nativeEdits: explicit,
    }),
    expect.objectContaining({
      classification: 'breaking',
      classificationSource: 'native',
      native: address,
    }),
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

it('classifies a whole properties-map addition only when its child changes are supported', () => {
  function document(payload: Record<string, unknown>) {
    const channel = { messages: { message: { payload } } };
    return {
      channels: { events: channel },
      operations: { publish: { action: 'send', channel } },
    };
  }
  const path = '/channels/events/messages/message/payload/properties';
  const before = document({ type: 'object' });
  for (const [properties, classification] of [
    [{ note: { type: 'string' } }, 'non-breaking'],
    [
      { note: { type: 'string' }, other: { oneOf: [{ type: 'integer' }] } },
      'unclassified',
    ],
  ] as const) {
    const after = document({ type: 'object', properties });
    expect(
      reconcilePayloadEdits(
        before,
        after,
        [{ path, type: 'unclassified', action: 'add', after: properties }],
        builtinPayloadAnalyzer,
      ),
    ).toEqual([expect.objectContaining({ classification })]);
  }
});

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
