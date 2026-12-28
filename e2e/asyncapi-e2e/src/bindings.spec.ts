import { execa } from 'execa';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

async function installedComparison(
  run: (compare: Compare) => Promise<void>,
  overrides?: Document,
) {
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
      async (workspace: { root: string }) => {
        if (overrides) {
          const overrideFile = 'overrides.json';
          await writeFile(
            join(workspace.root, overrideFile),
            JSON.stringify(overrides),
          );
          const configFile = join(workspace.root, 'nx.json');
          const config = JSON.parse(await readFile(configFile, 'utf8'));
          const plugin = config.plugins.find(
            (entry: { plugin?: string }) =>
              entry.plugin === '@hao-nx-toolkit/asyncapi',
          );
          plugin.options = {
            ...plugin.options,
            breaking: { ...plugin.options?.breaking, overrideFile },
          };
          await writeFile(configFile, JSON.stringify(config));
        }
        await run((pair, modes) => comparePair(workspace, pair, modes));
      },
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

const kafkaKeyPath = '/channels/c/messages/A/bindings/kafka/key';

function kafkaKeyFixture(key: Document, direction: Direction) {
  return contract(
    {
      c: {
        address: 'orders.created',
        messages: {
          A: {
            payload: { type: 'string' },
            bindings: { kafka: { bindingVersion: '0.5.0', key } },
          },
        },
      },
    },
    [route(direction, 'c')],
  );
}

function kafkaKeyOverride(suffix: string) {
  const path = kafkaKeyPath + suffix;
  const segments = path.slice(1).split('/');
  const classifier = {
    add: 'non-breaking',
    remove: 'non-breaking',
    edit: 'non-breaking',
  };
  // The native diff requires a classifier at each override prefix.
  return Object.fromEntries(
    segments.map((_, index) => [
      '/' + segments.slice(0, index + 1).join('/'),
      classifier,
    ]),
  );
}

it('blocks an independently rejected Kafka key value outside a partial override', async () => {
  const routes = [route('receive', 'c')];
  function fixture(values: number[]) {
    return kafkaKeyFixture({ type: 'integer', enum: values }, 'receive');
  }

  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      { before: fixture([1, 2, 3]), after: fixture([4, 5, 3]), rows: routes },
      ['artifact'],
    );
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          classification: 'non-breaking',
          classificationSource: 'override',
          path: kafkaKeyPath + '/enum/0',
          operation: 'receive',
          direction: 'receive',
        }),
        expect.objectContaining({
          classification: 'breaking',
          classificationSource: 'payload-analyzer',
          ruleId: 'kafka-key-enum-changed',
          path: kafkaKeyPath + '/enum/1',
          counterexample: 2,
          changedConstraint: { before: [1, 2, 3], after: [4, 5, 3] },
          operation: 'receive',
          direction: 'receive',
          message: expect.stringContaining('orders.created'),
        }),
      ]),
    );
    expect(details.artifact?.decision).toBe('fail');
  }, kafkaKeyOverride('/enum/0'));
}, 120_000);

it('blocks an independently required Kafka key property outside a partial override', async () => {
  const routes = [route('receive', 'c')];
  function fixture(required: string[]) {
    return kafkaKeyFixture(
      {
        type: 'object',
        properties: {
          a: { type: 'integer' },
          b: { type: 'integer' },
          c: { type: 'integer' },
        },
        required,
      },
      'receive',
    );
  }

  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      { before: fixture(['c']), after: fixture(['a', 'b', 'c']), rows: routes },
      ['artifact'],
    );
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          classification: 'non-breaking',
          classificationSource: 'override',
          path: kafkaKeyPath + '/required/0',
        }),
        expect.objectContaining({
          classification: 'breaking',
          classificationSource: 'payload-analyzer',
          ruleId: 'kafka-key-required-changed',
          operation: 'receive',
          direction: 'receive',
          message: expect.stringContaining('orders.created'),
        }),
      ]),
    );
    expect(details.artifact?.decision).toBe('fail');
  }, kafkaKeyOverride('/required/0'));
}, 120_000);

it('blocks an independently rejected Kafka key branch outside a partial override', async () => {
  const routes = [route('receive', 'c')];
  function fixture(...types: string[]) {
    return kafkaKeyFixture(
      { anyOf: types.map((type) => ({ type })) },
      'receive',
    );
  }

  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: fixture('boolean', 'integer', 'string'),
        after: fixture('boolean'),
        rows: routes,
      },
      ['artifact'],
    );
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          classification: 'non-breaking',
          classificationSource: 'override',
          path: kafkaKeyPath + '/anyOf/1',
        }),
        expect.objectContaining({
          classification: 'breaking',
          classificationSource: 'payload-analyzer',
          ruleId: 'kafka-key-composition-changed',
          path: kafkaKeyPath + '/anyOf/2',
          operation: 'receive',
          direction: 'receive',
          message: expect.stringContaining('orders.created'),
        }),
      ]),
    );
    expect(details.artifact?.decision).toBe('fail');
  }, kafkaKeyOverride('/anyOf/1'));
}, 120_000);

it('blocks a newly emitted Kafka key type outside a partial override', async () => {
  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: kafkaKeyFixture({ type: ['boolean'] }, 'send'),
        after: kafkaKeyFixture(
          { type: ['boolean', 'integer', 'string'] },
          'send',
        ),
        rows: [route('send', 'c')],
      },
      ['artifact'],
    );
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          classification: 'non-breaking',
          classificationSource: 'override',
          path: kafkaKeyPath + '/type/1',
        }),
        expect.objectContaining({
          classification: 'breaking',
          ruleId: 'kafka-key-type-changed',
          path: kafkaKeyPath + '/type/2',
          direction: 'send',
          counterexample: expect.any(String),
        }),
      ]),
    );
    expect(details.artifact?.decision).toBe('fail');
  }, kafkaKeyOverride('/type/1'));
}, 120_000);

it('passes when the Kafka key changes outside a partial override preserve receiver compatibility', async () => {
  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: kafkaKeyFixture(
          { type: 'integer', enum: [1, 2, 3] },
          'receive',
        ),
        after: kafkaKeyFixture(
          { type: 'integer', enum: [4, 2, 3, 5] },
          'receive',
        ),
        rows: [route('receive', 'c')],
      },
      ['artifact'],
    );
    expect(rows[0].findings).toEqual([
      expect.objectContaining({
        classification: 'non-breaking',
        classificationSource: 'override',
        path: kafkaKeyPath + '/enum/0',
      }),
      expect.objectContaining({
        classification: 'non-breaking',
        classificationSource: 'payload-analyzer',
        ruleId: 'kafka-key-enum-changed',
        path: kafkaKeyPath + '/enum/3',
        semanticResult: 'compatible',
      }),
    ]);
    expect(details.artifact?.decision).toBe('pass');
  }, kafkaKeyOverride('/enum/0'));
}, 120_000);

it('requires review when a partial Kafka key branch override leaves compatibility unresolved', async () => {
  function fixture(values: number[], labels: string[]) {
    return kafkaKeyFixture(
      {
        anyOf: [
          { type: 'integer', enum: values },
          { type: 'string', enum: labels },
        ],
      },
      'receive',
    );
  }

  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: fixture([1, 2], ['x']),
        after: fixture([4, 2], ['x', 'y']),
        rows: [route('receive', 'c')],
      },
      ['artifact'],
    );
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          classification: 'non-breaking',
          classificationSource: 'override',
          path: kafkaKeyPath + '/anyOf/0/enum/0',
        }),
        expect.objectContaining({
          classification: 'unclassified',
          severity: 'review-required',
          ruleId: 'kafka-key-composition-changed',
          location: kafkaKeyPath + '/anyOf',
          operation: 'receive',
          message: expect.stringContaining('orders.created'),
        }),
      ]),
    );
    expect(details.artifact?.decision).toBe('fail');
  }, kafkaKeyOverride('/anyOf/0/enum/0'));
}, 120_000);
