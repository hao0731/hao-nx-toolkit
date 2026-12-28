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
type Route = {
  id: string;
  operation: string;
  channel: string;
  direction: Direction;
};
type Pair = { before: Document; after: Document; rows: Route[] };
type CliResult = {
  details: Partial<Record<Mode, { decision: 'pass' | 'warn' | 'fail' }>>;
  rows: (Route & {
    effective: string;
    findings: Record<string, unknown>[];
  })[];
};
type Compare = (pair: Pair, modes: Mode[]) => Promise<CliResult>;

async function installedComparison(run: (compare: Compare) => Promise<void>) {
  const temporary = await mkdtemp(join(tmpdir(), 'asyncapi-bindings-e2e-'));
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

function route(direction: Direction, channel = 'events'): Route {
  return { id: direction, operation: direction, channel, direction };
}

function contract(channels: Document, routes: Route[]) {
  return {
    asyncapi: '3.0.0',
    info: { title: 'Binding compatibility fixtures', version: '1.0.0' },
    channels,
    operations: Object.fromEntries(
      routes.map(({ operation, channel, direction }) => [
        operation,
        { action: direction, channel: { $ref: '#/channels/' + channel } },
      ]),
    ),
  };
}

it('blocks a Kafka key type change for both operation directions in breaking', async () => {
  const routes = [route('send'), route('receive')];
  function fixture(type: string) {
    return contract(
      {
        events: {
          address: 'events',
          messages: {
            event: {
              payload: { type: 'string' },
              bindings: { kafka: { bindingVersion: '0.5.0', key: { type } } },
            },
          },
        },
      },
      routes,
    );
  }

  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      { before: fixture('string'), after: fixture('integer'), rows: routes },
      ['git'],
    );
    expect(details.git?.decision).toBe('fail');
    expect(rows).toHaveLength(2);
    for (const [index, row] of rows.entries()) {
      expect(row.findings).toEqual([
        expect.objectContaining({
          classification: 'breaking',
          operation: routes[index].operation,
          direction: routes[index].direction,
          messageName: 'event',
          ruleId: 'kafka-key-type-changed',
          location: '/channels/events/messages/event/bindings/kafka/key/type',
        }),
      ]);
    }
  });
}, 120_000);

it('blocks changes to named AMQP exchanges and queues in a saved bundle', async () => {
  const routes = [route('send', 'broadcast'), route('receive', 'inbox')];
  function fixture(exchange: string, queue: string) {
    return contract(
      {
        broadcast: {
          address: 'orders.created',
          bindings: {
            amqp: {
              bindingVersion: '0.3.0',
              is: 'routingKey',
              exchange: { type: 'topic', name: exchange },
            },
          },
          messages: { event: { payload: { type: 'string' } } },
        },
        inbox: {
          address: 'orders',
          bindings: {
            amqp: {
              bindingVersion: '0.3.0',
              is: 'queue',
              queue: { name: queue },
            },
          },
          messages: { event: { payload: { type: 'string' } } },
        },
      },
      routes,
    );
  }

  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: fixture('shop.events', 'shop.inbox'),
        after: fixture('shop.events.v2', 'shop.inbox.v2'),
        rows: routes,
      },
      ['artifact'],
    );
    expect(details.artifact?.decision).toBe('fail');
    expect(rows.map(({ findings }) => findings)).toEqual([
      [
        expect.objectContaining({
          classification: 'breaking',
          ruleId: 'amqp-destination-changed',
          operation: 'send',
          location: '/channels/broadcast/bindings/amqp/exchange/name',
          message: expect.stringContaining('orders.created'),
        }),
      ],
      [
        expect.objectContaining({
          classification: 'breaking',
          ruleId: 'amqp-destination-changed',
          operation: 'receive',
          location: '/channels/inbox/bindings/amqp/queue/name',
          message: expect.stringContaining('orders'),
        }),
      ],
    ]);
  });
}, 120_000);

it('keeps an unsupported AMQP option separate from a payload break in a verified rename', async () => {
  const routes = [route('send')];
  function fixture(type: string, durable: boolean) {
    return contract(
      {
        events: {
          address: 'orders.created',
          bindings: {
            amqp: {
              bindingVersion: '0.3.0',
              is: 'routingKey',
              exchange: { type: 'topic', name: 'shop.events', durable },
            },
          },
          messages: { event: { payload: { type } } },
        },
      },
      routes,
    );
  }

  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: fixture('string', true),
        after: fixture('integer', false),
        rows: routes,
      },
      ['rename'],
    );
    expect(details.rename?.decision).toBe('fail');
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          classification: 'breaking',
          ruleId: 'payload-type-changed',
          operation: 'send',
          location: expect.stringMatching(/\/messages\/event\/payload\/type$/),
        }),
        expect.objectContaining({
          classification: 'unclassified',
          severity: 'review-required',
          ruleId: 'binding-semantics-unsupported',
          operation: 'send',
          location: expect.stringMatching(
            /\/channels\/events\/bindings\/amqp\/exchange\/durable$/,
          ),
          message: expect.stringMatching(/AMQP.*outside.*orders\.created/),
        }),
      ]),
    );
  });
}, 120_000);

it('requires review for a Kafka server binding only on routes that select that server', async () => {
  const routes = [
    route('send', 'orders'),
    route('receive', 'returns'),
    { ...route('receive', 'audit'), id: 'audit', operation: 'audit' },
  ];
  function fixture(schemaRegistryUrl: string) {
    return {
      ...contract(
        {
          orders: {
            address: 'orders.created',
            servers: [{ $ref: '#/servers/orders' }],
            messages: { event: { payload: { type: 'string' } } },
          },
          returns: {
            address: 'orders.returned',
            servers: [{ $ref: '#/servers/returns' }],
            messages: { event: { payload: { type: 'string' } } },
          },
          audit: {
            address: 'orders.audited',
            servers: [],
            messages: { event: { payload: { type: 'string' } } },
          },
        },
        routes,
      ),
      servers: {
        orders: {
          host: 'orders.example.com:9092',
          protocol: 'kafka',
          bindings: { kafka: { bindingVersion: '0.5.0', schemaRegistryUrl } },
        },
        returns: { host: 'returns.example.com:9092', protocol: 'kafka' },
      },
    };
  }

  await installedComparison(async (compare) => {
    const { rows } = await compare(
      {
        before: fixture('https://registry.example.com'),
        after: fixture('https://registry-v2.example.com'),
        rows: routes,
      },
      ['git'],
    );
    expect(rows.map(({ findings }) => findings)).toEqual([
      [
        expect.objectContaining({
          classification: 'unclassified',
          operation: 'send',
          ruleId: 'binding-semantics-unsupported',
          location: '/servers/orders/bindings/kafka/schemaRegistryUrl',
          message: expect.stringMatching(/Kafka.*outside.*orders\.created/),
        }),
      ],
      [],
      [
        expect.objectContaining({
          classification: 'unclassified',
          operation: 'audit',
          ruleId: 'binding-semantics-unsupported',
          location: '/servers/orders/bindings/kafka/schemaRegistryUrl',
          message: expect.stringMatching(/Kafka.*outside.*orders\.audited/),
        }),
      ],
    ]);
  });
}, 120_000);

it('keeps identical Kafka and AMQP bindings quiet after a description edit', async () => {
  const routes = [route('send', 'events'), route('receive', 'inbox')];
  function fixture(description: string) {
    return contract(
      {
        events: {
          address: 'orders.created',
          messages: {
            event: {
              description,
              payload: { type: 'string' },
              bindings: {
                kafka: { bindingVersion: '0.5.0', key: { type: 'string' } },
              },
            },
          },
        },
        inbox: {
          address: 'orders',
          bindings: {
            amqp: {
              bindingVersion: '0.3.0',
              is: 'queue',
              queue: { name: 'shop.inbox' },
            },
          },
          messages: { event: { description, payload: { type: 'string' } } },
        },
      },
      routes,
    );
  }

  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: fixture('Original description.'),
        after: fixture('Updated description.'),
        rows: routes,
      },
      ['artifact'],
    );
    expect(details.artifact?.decision).toBe('pass');
    expect(rows.map(({ effective }) => effective)).toEqual([
      'compatible',
      'compatible',
    ]);
    expect(rows.flatMap(({ findings }) => findings)).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          location: expect.stringContaining('/bindings/'),
        }),
      ]),
    );
  });
}, 120_000);

it('blocks a Kafka key change on a selected reply in the reverse direction', async () => {
  const parent = route('receive', 'requests');
  const reply = { ...parent, channel: 'replies', direction: 'send' as const };
  function fixture(type: string) {
    const document = contract(
      {
        requests: {
          address: 'orders.requested',
          messages: { request: { payload: { type: 'string' } } },
        },
        replies: {
          address: 'orders.confirmed',
          messages: {
            response: { $ref: '#/components/messages/Response' },
          },
        },
      },
      [parent],
    );
    return {
      ...document,
      operations: {
        receive: {
          ...document.operations.receive,
          reply: {
            channel: { $ref: '#/channels/replies' },
            messages: [{ $ref: '#/channels/replies/messages/response' }],
          },
        },
      },
      components: {
        messages: {
          Response: {
            payload: { type: 'string' },
            bindings: { kafka: { bindingVersion: '0.5.0', key: { type } } },
          },
        },
      },
    };
  }

  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      { before: fixture('string'), after: fixture('integer'), rows: [reply] },
      ['git'],
    );
    expect(rows[0].findings).toEqual([
      expect.objectContaining({
        classification: 'breaking',
        operation: 'receive',
        direction: 'send',
        ruleId: 'kafka-key-type-changed',
        location:
          '/operations/receive/reply/channel/messages/response/bindings/kafka/key/type',
        message: expect.stringMatching(
          /Kafka message key schema.*orders\.confirmed.*reply.*receive/s,
        ),
      }),
    ]);
    expect(details.git?.decision).toBe('fail');
  });
}, 120_000);

it('compares the Kafka key when a selected channel alias is renamed', async () => {
  const routes = [route('send')];
  function fixture(alias: string, type: string) {
    const document = contract(
      {
        events: {
          address: 'orders.created',
          messages: { [alias]: { $ref: '#/components/messages/Order' } },
        },
      },
      routes,
    );
    return {
      ...document,
      operations: {
        send: {
          ...document.operations.send,
          messages: [{ $ref: '#/channels/events/messages/' + alias }],
        },
      },
      components: {
        messages: {
          Order: {
            payload: { type: 'string' },
            bindings: { kafka: { bindingVersion: '0.5.0', key: { type } } },
          },
        },
      },
    };
  }

  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: fixture('original', 'string'),
        after: fixture('renamed', 'integer'),
        rows: routes,
      },
      ['git'],
    );
    expect(
      rows[0].findings.filter(
        ({ classification }) => classification !== 'non-breaking',
      ),
    ).toEqual([
      expect.objectContaining({
        classification: 'breaking',
        operation: 'send',
        direction: 'send',
        messageName: 'renamed',
        ruleId: 'kafka-key-type-changed',
        location: '/channels/events/messages/renamed/bindings/kafka/key/type',
      }),
    ]);
    expect(details.git?.decision).toBe('fail');
  });
}, 120_000);

it('attributes an unsupported binding change only to operations selecting that reply', async () => {
  const parent = route('send', 'requests');
  const reply = {
    ...parent,
    channel: 'replies',
    direction: 'receive' as const,
  };
  function fixture(contentEncoding: string, unselectedKey: string) {
    const document = contract(
      {
        requests: {
          address: 'orders.requested',
          messages: { request: { payload: { type: 'string' } } },
        },
        replies: {
          address: 'orders.confirmed',
          messages: {
            response: {
              payload: { type: 'string' },
              bindings: { amqp: { bindingVersion: '0.3.0', contentEncoding } },
            },
            audit: {
              payload: { type: 'integer' },
              bindings: {
                kafka: {
                  bindingVersion: '0.5.0',
                  key: { type: unselectedKey },
                },
              },
            },
          },
        },
      },
      [parent],
    );
    return {
      ...document,
      operations: {
        send: {
          ...document.operations.send,
          reply: {
            channel: { $ref: '#/channels/replies' },
            messages: [{ $ref: '#/channels/replies/messages/response' }],
          },
        },
      },
    };
  }

  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: fixture('gzip', 'string'),
        after: fixture('identity', 'integer'),
        rows: [reply],
      },
      ['artifact'],
    );
    expect(
      rows[0].findings.filter(
        ({ operation }) => operation === parent.operation,
      ),
    ).toEqual([
      expect.objectContaining({
        classification: 'unclassified',
        severity: 'review-required',
        operation: 'send',
        direction: 'receive',
        ruleId: 'binding-semantics-unsupported',
        location:
          '/operations/send/reply/channel/messages/response/bindings/amqp/contentEncoding',
        message: expect.stringMatching(
          /AMQP.*outside.*orders\.confirmed.*reply.*send/s,
        ),
      }),
    ]);
    expect(details.artifact?.decision).toBe('fail');
  });
}, 120_000);
