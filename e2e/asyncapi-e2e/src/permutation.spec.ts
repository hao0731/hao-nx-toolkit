import { execa } from 'execa';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const packageRoot = new URL('../../../packages/asyncapi/', import.meta.url);
const workspaceHelper = new URL(
  '../../../tools/asyncapi-benchmark/workspace.mjs',
  import.meta.url,
);

type Route = {
  id: string;
  operation: string;
  channel: string;
  direction: 'send' | 'receive';
};

type Finding = {
  action: string;
  location: string;
  ruleId?: string;
};

type Comparison = {
  details: { artifact: { decision: string; unattributed: Finding[] } };
  rows: (Route & { findings: Finding[] })[];
};

const routes: Route[] = [
  {
    id: 'implicit',
    operation: 'implicit',
    channel: 'events',
    direction: 'send',
  },
  {
    id: 'explicit',
    operation: 'explicit',
    channel: 'events',
    direction: 'send',
  },
];

function message(tag: string, type: string, contentType: string, id: string) {
  return {
    contentType,
    correlationId: { location: '$message.header#/' + id },
    headers: {
      type: 'object',
      properties: { [id]: { type }, value: { type } },
      required: [id, 'value'],
    },
    payload: {
      type: 'object',
      properties: { tag: { type: 'string', const: tag } },
      required: ['tag'],
    },
    bindings: { kafka: { bindingVersion: '0.5.0', key: { type } } },
  };
}

function document(a: string, b: string, xTag = 'X') {
  const channel = { $ref: '#/channels/events' };
  return {
    asyncapi: '3.0.0',
    info: { title: 'Message alias permutation', version: '1.0.0' },
    channels: {
      events: {
        address: 'events',
        messages: {
          A: { $ref: '#/components/messages/' + a },
          B: { $ref: '#/components/messages/' + b },
        },
      },
    },
    operations: {
      implicit: { action: 'send', channel },
      explicit: {
        action: 'send',
        channel,
        messages: ['A', 'B'].map((alias) => ({
          $ref: '#/channels/events/messages/' + alias,
        })),
      },
    },
    components: {
      messages: {
        X: message(xTag, 'string', 'application/json', 'stringId'),
        Y: message('Y', 'integer', 'application/octet-stream', 'integerId'),
      },
    },
  };
}

async function compare(
  before: Record<string, unknown>,
  after: typeof before,
  selectedRoutes = routes,
): Promise<Comparison> {
  const temporary = await mkdtemp(join(tmpdir(), 'asyncapi-permutation-e2e-'));
  try {
    const archive = join(temporary, 'asyncapi.tgz');
    await execa('pnpm', ['pack', '--out', archive], { cwd: packageRoot });
    const { withInstalledWorkspace, comparePair } = await import(
      workspaceHelper.href
    );
    return await withInstalledWorkspace(
      {
        reference: archive,
        nxVersion: process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0',
      },
      (workspace: unknown) =>
        comparePair(workspace, { before, after, rows: selectedRoutes }, [
          'artifact',
        ]),
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

it('passes when selected component messages exchange channel aliases', async () => {
  const { details, rows } = await compare(
    document('X', 'Y'),
    document('Y', 'X'),
  );
  const report = details.artifact;
  expect({
    decision: report.decision,
    blocking: [
      ...new Set(
        [...report.unattributed, ...rows.flatMap(({ findings }) => findings)]
          .filter(({ action }) => action !== 'pass')
          .map(({ location, ruleId }) => ruleId ?? location),
      ),
    ],
  }).toEqual({ decision: 'pass', blocking: [] });
}, 120_000);

it('passes when disjoint selections follow their components across an alias swap', async () => {
  function selected(a: string, b: string, send: number, receive: number) {
    const fixture = document(a, b);
    const { channel, messages } = fixture.operations.explicit;
    return {
      ...fixture,
      operations: {
        publish: { action: 'send', channel, messages: [messages[send]] },
        subscribe: {
          action: 'receive',
          channel,
          messages: [messages[receive]],
        },
      },
    };
  }

  const { details, rows } = await compare(
    selected('X', 'Y', 0, 1),
    selected('Y', 'X', 1, 0),
    [
      {
        id: 'publish',
        operation: 'publish',
        channel: 'events',
        direction: 'send',
      },
      {
        id: 'subscribe',
        operation: 'subscribe',
        channel: 'events',
        direction: 'receive',
      },
    ],
  );

  expect({
    decision: details.artifact.decision,
    blocking: [
      ...new Set(
        [
          ...details.artifact.unattributed,
          ...rows.flatMap(({ findings }) => findings),
        ]
          .filter(({ action }) => action !== 'pass')
          .map(({ location, ruleId }) => ruleId ?? location),
      ),
    ],
  }).toEqual({ decision: 'pass', blocking: [] });
  for (const row of rows) {
    expect(row.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'pass',
          direction: row.direction,
          ruleId: 'operation-message-selection',
        }),
      ]),
    );
  }
}, 120_000);

it('reports a changed component constraint at its current alias after the swap', async () => {
  const { details, rows } = await compare(
    document('X', 'Y'),
    document('Y', 'X', 'Z'),
  );

  expect(details.artifact.decision).toBe('fail');
  expect(
    details.artifact.unattributed.filter(({ action }) => action !== 'pass'),
  ).toEqual([]);
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.findings.filter(({ action }) => action !== 'pass')).toEqual([
      expect.objectContaining({
        operation: row.operation,
        messageName: 'B',
        classification: 'breaking',
        direction: 'send',
        ruleId: 'payload-const-changed',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({
            path: '/components/messages/X/payload/properties/tag/const',
            before: 'X',
            after: 'Z',
          }),
        ]),
      }),
    ]);
  }
}, 120_000);

it('keeps an explicit reply selection compatible when its component aliases swap', async () => {
  function replyDocument(a: string, b: string) {
    const fixture = document(a, b);
    return {
      ...fixture,
      channels: {
        ...fixture.channels,
        requests: {
          address: 'requests',
          messages: { request: { payload: { type: 'string' } } },
        },
      },
      operations: {
        respond: {
          action: 'receive',
          channel: { $ref: '#/channels/requests' },
          reply: {
            channel: fixture.operations.explicit.channel,
            messages: fixture.operations.explicit.messages,
          },
        },
      },
    };
  }

  const { details, rows } = await compare(
    replyDocument('X', 'Y'),
    replyDocument('Y', 'X'),
    [
      {
        id: 'reply',
        operation: 'respond',
        direction: 'send',
        channel: 'events',
      },
    ],
  );

  expect(details.artifact.decision).toBe('pass');
  expect(rows).toMatchObject([
    {
      findings: expect.arrayContaining([
        expect.objectContaining({
          direction: 'send',
          ruleId: 'operation-message-selection',
          location: '/operations/respond/reply/messages',
          action: 'pass',
        }),
      ]),
    },
  ]);
}, 120_000);

it.each([
  {
    behavior: 'keeps the only selected reply',
    action: 'receive',
    direction: 'send',
    selection: ['B'],
  },
  {
    behavior: 'accepts an expanded incoming reply selection',
    action: 'send',
    direction: 'receive',
    selection: ['B', 'C'],
  },
] as const)(
  '$behavior through a three-way alias rotation',
  async ({ action, direction, selection }) => {
    function replySelection(
      a: string,
      b: string,
      c: string,
      selected: readonly string[],
    ) {
      const fixture = document(a, b);
      return {
        ...fixture,
        channels: {
          events: {
            ...fixture.channels.events,
            messages: {
              ...fixture.channels.events.messages,
              C: { $ref: '#/components/messages/' + c },
            },
          },
          requests: {
            address: 'requests',
            messages: { request: { payload: { type: 'string' } } },
          },
        },
        operations: {
          respond: {
            action,
            channel: { $ref: '#/channels/requests' },
            reply: {
              channel: fixture.operations.explicit.channel,
              messages: selected.map((alias) => ({
                $ref: '#/channels/events/messages/' + alias,
              })),
            },
          },
        },
        components: {
          messages: {
            ...fixture.components.messages,
            Z: message('Z', 'boolean', 'application/xml', 'booleanId'),
          },
        },
      };
    }

    const { details, rows } = await compare(
      replySelection('X', 'Y', 'Z', ['A']),
      replySelection('Z', 'X', 'Y', selection),
      [
        {
          id: 'reply',
          operation: 'respond',
          direction,
          channel: 'events',
        },
      ],
    );

    expect({
      decision: details.artifact.decision,
      blocking: [...details.artifact.unattributed, ...rows[0].findings]
        .filter(({ action }) => action !== 'pass')
        .map(({ location, ruleId }) => ruleId ?? location),
    }).toEqual({ decision: 'pass', blocking: [] });
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'pass',
          direction,
          ruleId: 'operation-message-selection',
          location: '/operations/respond/reply/messages',
        }),
      ]),
    );
  },
  120_000,
);
