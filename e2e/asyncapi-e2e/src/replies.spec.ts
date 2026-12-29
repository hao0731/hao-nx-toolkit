import { execa } from 'execa';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const packageRoot = new URL('../../../packages/asyncapi/', import.meta.url);
const workspaceHelper = new URL(
  '../../../tools/asyncapi-benchmark/workspace.mjs',
  import.meta.url,
);

type Document = Record<string, unknown>;
type Direction = 'send' | 'receive';
type Mode = 'git' | 'artifact' | 'rename';
type Row = {
  id: string;
  operation: string;
  channel: string;
  direction: Direction;
};
type Pair = { before: Document; after: Document; rows: Row[] };
type CliResult = {
  details: Partial<Record<Mode, { decision: 'pass' | 'warn' | 'fail' }>>;
  rows: (Row & {
    mode: Mode;
    semantic: string;
    effective: string;
    policyDecision: string;
    findings: Record<string, unknown>[];
    preview: Record<string, unknown>[];
  })[];
};
type Compare = (pair: Pair, modes: Mode[]) => Promise<CliResult>;

async function installedComparison(run: (compare: Compare) => Promise<void>) {
  const temporary = await mkdtemp(join(tmpdir(), 'asyncapi-replies-e2e-'));
  try {
    const archive = join(temporary, 'asyncapi.tgz');
    await execa('pnpm', ['pack', '--out', archive], { cwd: packageRoot });
    const { withInstalledWorkspace, comparePair } = await import(
      workspaceHelper.href
    );
    await withInstalledWorkspace(
      {
        reference: archive,
        nxVersion: process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0',
      },
      (workspace: unknown) =>
        run((pair, modes) => comparePair(workspace, pair, modes)),
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

const ref = ($ref: string) => ({ $ref });
const string = { type: 'string' };

function fixture(address: string) {
  return {
    asyncapi: '3.0.0',
    info: { title: 'Reply compatibility', version: '1.0.0' },
    channels: {
      requests: {
        address: 'requests',
        messages: { request: { payload: string } },
      },
      replies: {
        address,
        messages: { response: ref('#/components/messages/Response') },
      },
    },
    operations: {
      responder: {
        action: 'receive',
        channel: ref('#/channels/requests'),
        reply: {
          channel: ref('#/channels/replies'),
          messages: [ref('#/channels/replies/messages/response')],
        },
      },
    },
    components: { messages: { Response: { payload: string } } },
  };
}

it('breaks when a responder sends to a different fixed reply destination', async () => {
  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: fixture('replies'),
        after: fixture('replies.v2'),
        rows: [
          {
            id: 'responder',
            operation: 'responder',
            channel: 'replies',
            direction: 'send',
          },
        ],
      },
      ['git'],
    );
    expect(details.git?.decision).toBe('fail');
    expect(rows).toMatchObject([
      {
        effective: 'breaking',
        findings: expect.arrayContaining([
          expect.objectContaining({
            classification: 'breaking',
            operation: 'responder',
            direction: 'send',
            location: '/operations/responder/reply/channel/address',
            message: expect.stringContaining('replies.v2'),
          }),
        ]),
      },
    ]);
  });
}, 120_000);

it('distinguishes reply removal from a change to a dynamic reply route', async () => {
  function routed(location: string, remove = false) {
    const base = fixture('replies');
    const request = {
      payload: {
        type: 'object',
        properties: { first: string, second: string },
        required: ['first', 'second'],
      },
    };
    const { reply, ...primary } = base.operations.responder;
    return {
      ...base,
      channels: {
        ...base.channels,
        requests: { ...base.channels.requests, messages: { request } },
        replies: { ...base.channels.replies, address: null },
      },
      operations: {
        responder: { ...primary, reply: { ...reply, address: { location } } },
        removed: remove ? primary : { ...primary, reply },
      },
    };
  }

  await installedComparison(async (compare) => {
    const { rows } = await compare(
      {
        before: routed('$message.payload#/first'),
        after: routed('$message.payload#/second', true),
        rows: ['responder', 'removed'].map((operation) => ({
          id: operation,
          operation,
          channel: 'replies',
          direction: 'send',
        })),
      },
      ['git'],
    );
    expect(rows).toMatchObject([
      {
        semantic: 'review',
        effective: 'review',
        findings: expect.arrayContaining([
          expect.objectContaining({
            classification: 'unclassified',
            location: '/operations/responder/reply/address/location',
            operation: 'responder',
            direction: 'send',
          }),
        ]),
      },
      {
        effective: 'breaking',
        findings: expect.arrayContaining([
          expect.objectContaining({
            classification: 'breaking',
            location: '/operations/removed/reply',
            operation: 'removed',
            direction: 'send',
          }),
        ]),
      },
    ]);
  });
}, 120_000);

it('uses reverse directions for a referenced reply payload and header', async () => {
  function exchange(values: string[]) {
    const base = fixture('replies');
    const schema = {
      type: 'object',
      properties: { trace: { type: 'string', enum: values } },
      required: ['trace'],
    };
    return {
      ...base,
      operations: {
        ...base.operations,
        requester: { ...base.operations.responder, action: 'send' },
      },
      components: {
        messages: {
          Response: {
            payload: ref('#/components/schemas/Value'),
            headers: ref('#/components/schemas/Value'),
          },
        },
        schemas: { Value: schema },
      },
    };
  }

  await installedComparison(async (compare) => {
    const { rows } = await compare(
      {
        before: exchange(['original']),
        after: exchange(['original', 'added']),
        rows: [
          {
            id: 'requester',
            operation: 'requester',
            channel: 'replies',
            direction: 'receive',
          },
          {
            id: 'responder',
            operation: 'responder',
            channel: 'replies',
            direction: 'send',
          },
        ],
      },
      ['git', 'artifact'],
    );
    expect(rows).toHaveLength(4);
    for (const mode of ['git', 'artifact']) {
      const [requester, responder] = rows.filter((row) => row.mode === mode);
      expect(requester).toMatchObject({
        semantic: 'compatible',
        effective: 'compatible',
        policyDecision: 'pass',
        preview: expect.arrayContaining(
          ['payload', 'message-headers'].map((prefix) =>
            expect.objectContaining({
              operation: 'requester',
              direction: 'receive',
              messageName: 'response',
              schemaPath: '/properties/trace/enum',
              ruleId: prefix + '-enum-changed',
              location: `/operations/requester/reply/channel/messages/response/${prefix === 'payload' ? 'payload' : 'headers'}/properties/trace/enum`,
              proposed: expect.objectContaining({
                classification: 'non-breaking',
              }),
            }),
          ),
        ),
      });
      expect(responder).toMatchObject({
        semantic: 'breaking',
        effective: 'breaking',
        policyDecision: 'fail',
        findings: expect.arrayContaining(
          ['payload', 'message-headers'].map((prefix) =>
            expect.objectContaining({
              operation: 'responder',
              direction: 'send',
              messageName: 'response',
              schemaPath: '/properties/trace/enum',
              ruleId: prefix + '-enum-changed',
              location: `/operations/responder/reply/channel/messages/response/${prefix === 'payload' ? 'payload' : 'headers'}/properties/trace/enum`,
              message: expect.stringContaining('parent operation receives'),
              classification: 'breaking',
            }),
          ),
        ),
      });
    }
  });
}, 120_000);

it('breaks only the responder that implicitly selects a new reply during a verified rename', async () => {
  function selection(expanded: boolean) {
    const base = fixture('replies');
    const { reply, ...primary } = base.operations.responder;
    return {
      ...base,
      channels: {
        ...base.channels,
        replies: {
          ...base.channels.replies,
          messages: {
            response: { payload: { type: 'string', enum: ['A'] } },
            ...(expanded && {
              alternative: { payload: { type: 'string', enum: ['B'] } },
            }),
          },
        },
      },
      operations: {
        responder: { ...primary, reply: { channel: reply.channel } },
        selected: { ...primary, reply },
      },
    };
  }
  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: selection(false),
        after: selection(true),
        rows: ['responder', 'selected'].map((operation) => ({
          id: operation,
          operation,
          channel: 'replies',
          direction: 'send',
        })),
      },
      ['rename'],
    );
    expect(details.rename?.decision).toBe('fail');
    expect(rows).toMatchObject([
      {
        semantic: 'breaking',
        effective: 'breaking',
        findings: expect.arrayContaining([
          expect.objectContaining({
            operation: 'responder',
            direction: 'send',
            location: expect.stringMatching(
              /\/operations\/responder\/reply\/messages$/,
            ),
            classification: 'breaking',
          }),
        ]),
      },
      { effective: 'compatible', policyDecision: 'pass', findings: [] },
    ]);
  });
}, 120_000);

it('breaks only the message inheriting a changed default content type', async () => {
  function withDefault(defaultContentType: string) {
    const base = fixture('replies');
    const channel = (contentType?: string) => ({
      address: contentType ? 'pinned' : 'inheriting',
      messages: {
        event: { payload: string, ...(contentType && { contentType }) },
      },
    });
    const operation = (name: string) => ({
      action: 'send',
      channel: ref('#/channels/' + name),
    });
    return {
      ...base,
      defaultContentType,
      channels: { inheriting: channel(), pinned: channel('application/json') },
      operations: {
        inheriting: operation('inheriting'),
        pinned: operation('pinned'),
      },
      components: {},
    };
  }

  await installedComparison(async (compare) => {
    const { rows } = await compare(
      {
        before: withDefault('application/json'),
        after: withDefault('application/octet-stream'),
        rows: ['inheriting', 'pinned'].map((operation) => ({
          id: operation,
          operation,
          channel: operation,
          direction: 'send',
        })),
      },
      ['git'],
    );
    expect(rows).toMatchObject([
      {
        effective: 'breaking',
        findings: expect.arrayContaining([
          expect.objectContaining({
            classification: 'breaking',
            operation: 'inheriting',
            messageName: 'event',
            location: '/channels/inheriting/messages/event/contentType',
            message: expect.stringMatching(
              /application\/json.*application\/octet-stream/,
            ),
          }),
        ]),
      },
      { effective: 'compatible', policyDecision: 'pass', findings: [] },
    ]);
  });
}, 120_000);

function correlationFixture(location: string, remove = false) {
  const base = fixture('replies');
  const field = {
    type: 'object',
    properties: { trace: string, optional: string },
    required: ['trace'],
  };
  return {
    ...base,
    components: {
      messages: {
        Response: {
          payload: field,
          headers: field,
          ...(!remove && {
            correlationId: ref('#/components/correlationIds/Trace'),
          }),
        },
      },
      correlationIds: {
        Trace: { location, description: 'Trace for the reply.' },
      },
    },
  };
}

const responder = {
  id: 'responder',
  operation: 'responder',
  channel: 'replies',
  direction: 'send',
} as const;

it('blocks a verified rename when a referenced reply loses or relocates its correlation ID', async () => {
  const original = '$message.header#/trace';
  const relocated = '$message.payload#/trace';
  await installedComparison(async (compare) => {
    for (const [after, changedTo] of [
      [correlationFixture(original, true), 'absent'],
      [correlationFixture(relocated), relocated],
    ] as const) {
      const { rows, details } = await compare(
        {
          before: correlationFixture(original),
          after,
          rows: [responder],
        },
        ['rename'],
      );
      expect(details.rename?.decision).toBe('fail');
      expect(rows).toMatchObject([
        {
          semantic: 'breaking',
          effective: 'breaking',
          findings: expect.arrayContaining([
            expect.objectContaining({
              classification: 'breaking',
              operation: 'responder',
              direction: 'send',
              messageName: 'response',
              location: expect.stringMatching(
                /\/operations\/responder\/reply\/channel\/messages\/response\/correlationId\/location$/,
              ),
              message: expect.stringContaining(original),
            }),
          ]),
        },
      ]);
      expect(rows[0].findings).toContainEqual(
        expect.objectContaining({
          messageName: 'response',
          message: expect.stringContaining(changedTo),
        }),
      );
    }
  });
}, 120_000);

it('requires review when the new correlation lookup cannot be resolved to a required field', async () => {
  const oldLocation = '$message.header#/trace';
  const newLocation = '$message.payload#/optional';
  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: correlationFixture(oldLocation),
        after: correlationFixture(newLocation),
        rows: [responder],
      },
      ['git'],
    );
    expect(details.git?.decision).toBe('fail');
    expect(rows).toMatchObject([
      {
        semantic: 'review',
        effective: 'review',
        findings: expect.arrayContaining([
          expect.objectContaining({
            classification: 'unclassified',
            operation: 'responder',
            messageName: 'response',
            message: expect.stringMatching(/could not establish/i),
          }),
        ]),
      },
    ]);
    expect(rows[0].findings).toContainEqual(
      expect.objectContaining({
        message: expect.stringMatching(
          /\$message\.header#\/trace.*\$message\.payload#\/optional/,
        ),
      }),
    );
  });
}, 120_000);

it('preserves an inherited encoding and documents the same correlation lookup in a saved bundle', async () => {
  const contentType = 'application/json';
  function documented(explicit: boolean) {
    const base = correlationFixture('$message.header#/trace');
    const { components } = base;
    return {
      ...base,
      defaultContentType: contentType,
      components: {
        ...components,
        messages: {
          Response: {
            ...components.messages.Response,
            ...(explicit && { contentType }),
          },
        },
        correlationIds: {
          Trace: {
            ...components.correlationIds.Trace,
            description: explicit
              ? 'A trace ID in the reply header.'
              : 'Trace for the reply.',
          },
        },
      },
    };
  }

  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: documented(false),
        after: documented(true),
        rows: [responder],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision, JSON.stringify(rows[0].findings)).toBe(
      'pass',
    );
    expect(rows).toMatchObject([
      {
        effective: 'compatible',
        policyDecision: 'pass',
      },
    ]);
  });
}, 120_000);

it('reports independent type breaks for the primary message and a component reply', async () => {
  function exchange(type: string) {
    const base = fixture('replies');
    const { reply, ...primary } = base.operations.responder;
    return {
      ...base,
      channels: {
        ...base.channels,
        requests: {
          ...base.channels.requests,
          messages: { request: { payload: { type } } },
        },
      },
      operations: {
        responder: { ...primary, reply: ref('#/components/replies/Response') },
      },
      components: {
        replies: { Response: reply },
        messages: {
          Response: {
            payload: string,
            headers: {
              type: 'object',
              properties: { trace: { type } },
              required: ['trace'],
            },
          },
        },
      },
    };
  }

  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: exchange('string'),
        after: exchange('integer'),
        rows: [responder],
      },
      ['git'],
    );
    expect(details.git?.decision).toBe('fail');
    const breaking = rows[0].findings.filter(
      (finding) => finding.classification === 'breaking',
    );
    expect(breaking).toHaveLength(2);
    expect(breaking).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'responder',
          direction: 'receive',
          messageName: 'request',
          location: '/channels/requests/messages/request/payload/type',
        }),
        expect.objectContaining({
          operation: 'responder',
          direction: 'send',
          messageName: 'response',
          location:
            '/operations/responder/reply/channel/messages/response/headers/properties/trace/type',
        }),
      ]),
    );
  });
}, 120_000);

it('passes when every selected message pins its encoding and only the unused default changes', async () => {
  function pinned(defaultContentType: string) {
    return {
      asyncapi: '3.0.0',
      info: { title: 'Pinned encoding', version: '1.0.0' },
      defaultContentType,
      channels: {
        events: {
          address: 'events',
          messages: {
            event: { payload: string, contentType: 'application/json' },
          },
        },
      },
      operations: {
        publisher: { action: 'send', channel: ref('#/channels/events') },
      },
    };
  }

  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: pinned('application/json'),
        after: pinned('application/octet-stream'),
        rows: [
          {
            id: 'publisher',
            operation: 'publisher',
            channel: 'events',
            direction: 'send',
          },
        ],
      },
      ['git'],
    );
    expect(details.git?.decision).toBe('pass');
    expect(rows).toMatchObject([
      { effective: 'compatible', policyDecision: 'pass' },
    ]);
  });
}, 120_000);
