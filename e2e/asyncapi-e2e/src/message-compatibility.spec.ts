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
type Row = {
  id: string;
  operation: string;
  channel: string;
  direction: Direction;
};
type Pair = { before: Document; after: Document; rows: Row[] };
type CliResult = {
  details: Partial<
    Record<
      Mode,
      {
        decision: 'pass' | 'warn' | 'fail';
        unattributed: Record<string, unknown>[];
      }
    >
  >;
  rows: (Row & {
    mode: Mode;
    semantic: string;
    effective: string;
    policyDecision: string;
    findings: Record<string, unknown>[];
  })[];
};
type Compare = (pair: Pair, modes: Mode[]) => Promise<CliResult>;

async function installedComparison(
  run: (compare: Compare) => Promise<void>,
  overrides?: Document,
  unclassified: 'error' | 'warn' = 'error',
) {
  const temporary = await mkdtemp(join(tmpdir(), 'asyncapi-messages-e2e-'));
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
      async (workspace: {
        root: string;
        nx(args: string[]): Promise<unknown>;
      }) => {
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
        await run((pair, modes) =>
          comparePair(
            {
              ...workspace,
              nx: (args: string[]) =>
                workspace.nx(
                  args.map((arg) =>
                    arg === '--policy.unclassified=error'
                      ? '--policy.unclassified=' + unclassified
                      : arg,
                  ),
                ),
            },
            pair,
            modes,
          ),
        );
      },
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function contract(
  channels: Document,
  operations: Document,
  components?: Document,
) {
  return {
    asyncapi: '3.0.0',
    info: { title: 'Message compatibility fixtures', version: '1.0.0' },
    channels,
    operations,
    ...(components && { components }),
  };
}

function operation(
  direction: Direction,
  channel: string,
  selection?: string[],
) {
  return {
    action: direction,
    channel: { $ref: '#/channels/' + channel },
    ...(selection && {
      messages: selection.map((key) => ({
        $ref: '#/channels/' + channel + '/messages/' + key,
      })),
    }),
  };
}

function tagged(tag: string) {
  return {
    payload: {
      type: 'object',
      properties: {
        event: { type: 'string', enum: [tag] },
      },
      required: ['event'],
    },
  };
}

it('compares an implicit sender expansion without affecting an explicit sender in a saved bundle', async () => {
  const selected = {
    id: 'selected',
    operation: 'selected',
    channel: 'events',
    direction: 'send',
  } as const;
  const implicit = { ...selected, id: 'implicit', operation: 'implicit' };
  function fixture(messages: Document) {
    return contract(
      { events: { address: 'events', messages } },
      {
        selected: operation('send', 'events', ['A']),
        implicit: operation('send', 'events'),
      },
    );
  }

  await installedComparison(async (compare) => {
    const { rows } = await compare(
      {
        before: fixture({ A: tagged('A') }),
        after: fixture({ A: tagged('A'), B: tagged('B') }),
        rows: [implicit, selected],
      },
      ['artifact'],
    );
    expect(rows).toMatchObject([
      {
        id: 'implicit',
        semantic: 'breaking',
        effective: 'breaking',
        policyDecision: 'fail',
        findings: expect.arrayContaining([
          expect.objectContaining({
            operation: 'implicit',
            ruleId: 'operation-message-selection',
            location: '/operations/implicit/messages',
            classification: 'breaking',
          }),
        ]),
      },
      {
        id: 'selected',
        effective: 'compatible',
        policyDecision: 'pass',
        findings: [],
      },
    ]);
  });
}, 120_000);

const directions = ['send', 'receive'] as const;

function header(required: boolean, value: Document) {
  return {
    type: 'object',
    properties: { tenant: value },
    ...(required && { required: ['tenant'] }),
  };
}

function fixturePair(
  cases: {
    id: string;
    direction: Direction;
    messages: [Document, Document];
    selection: [string[] | undefined, string[] | undefined];
  }[],
): Pair {
  const revision = (side: 0 | 1) =>
    contract(
      Object.fromEntries(
        cases.map(({ id, messages }) => [
          id,
          { address: id, messages: messages[side] },
        ]),
      ),
      Object.fromEntries(
        cases.map(({ id, direction, selection }) => [
          id,
          operation(direction, id, selection[side]),
        ]),
      ),
    );
  return {
    before: revision(0),
    after: revision(1),
    rows: cases.map(({ id, direction }) => ({
      id,
      operation: id,
      channel: id,
      direction,
    })),
  };
}

it('classifies header rules and effective message selections in both directions', async () => {
  const string = { type: 'string' };
  const integer = { type: 'integer' };
  const first = header(true, { ...string, enum: ['a'] });
  const expanded = header(true, { ...string, enum: ['a', 'b'] });
  const headerCases = [
    [
      'required',
      header(false, string),
      header(true, string),
      'receive',
      '/required',
    ],
    [
      'optional',
      header(true, string),
      header(false, string),
      'send',
      '/required',
    ],
    ['enum', first, expanded, 'send', '/properties/tenant/enum'],
    [
      'type',
      header(true, string),
      header(true, integer),
      'both',
      '/properties/tenant/type',
    ],
  ] as const;
  const selectionCases = [
    ['expand', ['A'], ['A', 'B'], 'send'],
    ['narrow', ['A', 'B'], ['A'], 'receive'],
    ['reorder', ['A', 'B'], ['B', 'A'], undefined],
    ['implicit', ['A', 'B'], undefined, undefined],
  ] as const;
  const variants = { A: tagged('A'), B: tagged('B') };
  const cases = directions.flatMap((direction) => [
    ...headerCases.map(([name, oldHeader, newHeader, breaks, path]) => ({
      id: 'header-' + name + '-' + direction,
      direction,
      messages: [
        { event: { payload: string, headers: oldHeader } },
        { event: { payload: string, headers: newHeader } },
      ] as [Document, Document],
      selection: [['event'], ['event']] as [string[], string[]],
      breaking: breaks === 'both' || breaks === direction,
      schemaPath: path,
    })),
    ...selectionCases.map(([name, before, after, breaks]) => ({
      id: 'selection-' + name + '-' + direction,
      direction,
      messages: [variants, variants] as [Document, Document],
      selection: [[...before], after && [...after]] as [
        string[],
        string[] | undefined,
      ],
      breaking: breaks === direction,
      schemaPath: undefined,
    })),
  ]);
  const changedPayload = fixturePair([
    {
      id: 'reorder-with-break',
      direction: 'send',
      messages: [
        { ...variants, A: { payload: string } },
        { ...variants, A: { payload: integer } },
      ],
      selection: [
        ['A', 'B'],
        ['B', 'A'],
      ],
    },
  ]);

  await installedComparison(async (compare) => {
    for (const breaking of [false, true]) {
      const selected = cases.filter(
        (row) =>
          row.breaking === breaking && row.id !== 'selection-narrow-send',
      );
      const { rows, details } = await compare(fixturePair(selected), [
        'artifact',
      ]);
      expect(details.artifact?.decision).toBe(breaking ? 'fail' : 'pass');
      expect(rows).toHaveLength(selected.length);
      for (const [index, row] of rows.entries()) {
        const expected = selected[index];
        expect(row, row.id).toMatchObject({
          id: expected.id,
          semantic: breaking ? 'breaking' : 'compatible',
          effective: breaking ? 'breaking' : 'compatible',
          policyDecision: breaking ? 'fail' : 'pass',
        });
        if (expected.schemaPath)
          expect(row.findings).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                operation: row.id,
                schemaPath: expected.schemaPath,
                direction: expected.direction,
                messageName: 'event',
                location:
                  '/channels/' +
                  row.id +
                  '/messages/event/headers' +
                  expected.schemaPath,
              }),
            ]),
          );
      }
    }

    const { rows: narrowed, details } = await compare(
      fixturePair(cases.filter(({ id }) => id === 'selection-narrow-send')),
      ['artifact'],
    );
    expect(details.artifact?.decision).toBe('fail');
    expect(narrowed).toMatchObject([
      {
        semantic: 'compatible',
        effective: 'review',
        policyDecision: 'fail',
        findings: expect.arrayContaining([
          expect.objectContaining({
            ruleId: 'operation-message-selection',
            semanticResult: 'compatible',
            nativeEdits: [
              expect.objectContaining({
                path: '/operations/selection-narrow-send/messages/1',
                nativeClassification: 'breaking',
              }),
            ],
          }),
        ]),
      },
    ]);

    const { rows: reordered } = await compare(changedPayload, ['artifact']);
    expect(reordered).toMatchObject([
      {
        semantic: 'breaking',
        effective: 'breaking',
        policyDecision: 'fail',
        findings: expect.arrayContaining([
          expect.objectContaining({
            ruleId: 'payload-type-changed',
            classification: 'breaking',
            messageName: 'A',
          }),
          expect.objectContaining({
            ruleId: 'operation-message-selection',
            classification: 'non-breaking',
          }),
        ]),
      },
    ]);
    expect(reordered[0].findings).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ classification: 'unclassified' }),
      ]),
    );
  });
}, 120_000);

it('keeps shared header and payload breaks separate across baseline modes', async () => {
  const selected = {
    id: 'selected',
    operation: 'selected',
    channel: 'events',
    direction: 'send',
  } as const;
  const skip = { ...selected, id: 'skip', operation: 'skip' };
  const action = {
    ...selected,
    id: 'action',
    operation: 'action',
    channel: 'actions',
    direction: 'receive',
  } as const;
  const address = {
    ...selected,
    id: 'address',
    operation: 'address',
    channel: 'addresses',
  } as const;
  function fixture(after: boolean) {
    const ref = { $ref: '#/components/schemas/Shared' };
    return contract(
      {
        events: {
          address: 'events',
          messages: {
            selected: { $ref: '#/components/messages/Event' },
            skipped: tagged('skip'),
          },
        },
        actions: { address: 'actions', messages: { event: tagged('action') } },
        addresses: {
          address: after ? 'notices.v2' : 'notices',
          messages: { event: tagged('address') },
        },
      },
      {
        selected: operation('send', 'events', ['selected']),
        skip: operation('send', 'events', ['skipped']),
        action: operation(after ? 'receive' : 'send', 'actions'),
        address: operation('send', 'addresses'),
      },
      {
        messages: { Event: { payload: ref, headers: ref } },
        schemas: {
          Shared: header(true, {
            type: 'string',
            enum: after ? ['a', 'b'] : ['a'],
          }),
        },
      },
    );
  }

  await installedComparison(async (compare) => {
    const modes = ['git', 'artifact', 'rename'] as const;
    const { rows } = await compare(
      {
        before: fixture(false),
        after: fixture(true),
        rows: [selected, skip, action, address],
      },
      [...modes],
    );
    expect(rows).toHaveLength(12);
    for (const mode of modes) {
      const [content, unselected, reversed, routed] = rows.filter(
        (row) => row.mode === mode,
      );
      const classification = 'breaking';
      expect(content).toMatchObject({
        effective: classification,
        findings: expect.arrayContaining([
          expect.objectContaining({
            location: expect.stringMatching(
              /\/channels\/events\/messages\/selected\/headers\/properties\/tenant\/enum$/,
            ),
            operation: 'selected',
            messageName: 'selected',
            direction: 'send',
            classification,
          }),
          expect.objectContaining({
            location: expect.stringMatching(
              /\/channels\/events\/messages\/selected\/payload\/properties\/tenant\/enum\/\d+$/,
            ),
            operation: 'selected',
            messageName: 'selected',
            direction: 'send',
            classification,
          }),
        ]),
      });
      expect(
        content.findings.filter(
          (finding) => finding.classification === classification,
        ),
      ).toHaveLength(2);
      expect(unselected).toMatchObject({
        effective: 'compatible',
        policyDecision: 'pass',
      });
      expect(reversed.findings).toContainEqual(
        expect.objectContaining({
          ruleId: 'operation-action-changed',
          operation: 'action',
          classification,
          message: expect.stringContaining('actions'),
        }),
      );
      expect(
        routed.findings.filter(
          (finding) => finding.classification === classification,
        ),
      ).toMatchObject([
        {
          ruleId: 'channel-address-changed',
          operation: 'address',
          location: expect.stringMatching(/\/channels\/addresses\/address$/),
          nativeEdits: expect.arrayContaining([
            expect.objectContaining({
              path: '/channels/addresses/address',
              nativeClassification: 'breaking',
            }),
          ]),
        },
      ]);
    }
  });
}, 120_000);

function eventsRow(direction: Direction): Row {
  return {
    id: 'subscribe',
    operation: 'subscribe',
    channel: 'events',
    direction,
  };
}

function referencedVariants(
  direction: Direction,
  selected: string[],
  defined = selected,
) {
  return contract(
    {
      events: {
        address: 'events',
        messages: {
          event: {
            payload: {
              oneOf: selected.map((tag) => ({
                $ref: '#/components/schemas/' + tag,
              })),
            },
          },
        },
      },
    },
    { subscribe: operation(direction, 'events') },
    {
      schemas: Object.fromEntries(
        defined.map((tag) => [
          tag,
          {
            type: 'object',
            properties: { event: { type: 'string', const: tag } },
            required: ['event'],
          },
        ]),
      ),
    },
  );
}

it('accepts a new referenced oneOf variant for a receiver', async () => {
  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: referencedVariants('receive', ['A', 'B']),
        after: referencedVariants('receive', ['A', 'B', 'C']),
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision, JSON.stringify(details.artifact)).toBe(
      'pass',
    );
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'subscribe',
          classification: 'non-breaking',
          schemaPath: '/oneOf',
          nativeEdits: expect.arrayContaining([
            expect.objectContaining({ path: '/components/schemas/C' }),
          ]),
        }),
      ]),
    );
  });
}, 120_000);

function referencedMessages(direction: Direction, selected: string[]) {
  return contract(
    {
      events: {
        address: 'events',
        messages: Object.fromEntries(
          selected.map((tag) => [
            tag,
            { $ref: '#/components/messages/' + tag },
          ]),
        ),
      },
    },
    { subscribe: operation(direction, 'events') },
    {
      messages: Object.fromEntries(selected.map((tag) => [tag, tagged(tag)])),
    },
  );
}

it('accepts a new referenced message for an implicit receiver', async () => {
  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: referencedMessages('receive', ['A']),
        after: referencedMessages('receive', ['A', 'B']),
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision, JSON.stringify(details.artifact)).toBe(
      'pass',
    );
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'subscribe',
          classification: 'non-breaking',
          ruleId: 'operation-message-selection',
          nativeEdits: expect.arrayContaining([
            expect.objectContaining({ path: '/components/messages/B' }),
          ]),
        }),
      ]),
    );
  });
}, 120_000);

function expectSelectionDefinitions(
  findings: Document[],
  definitions: Document[],
  context?: Document,
) {
  expect(findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        ruleId: 'operation-message-selection',
        classification: 'non-breaking',
        ...context,
        nativeEdits: expect.arrayContaining(
          definitions.map((definition) => expect.objectContaining(definition)),
        ),
      }),
    ]),
  );
}

it('reconciles the payload schema of an added referenced message', async () => {
  const before = referencedMessages('receive', ['A']);
  const revision = referencedMessages('receive', ['A', 'B']);
  const after = {
    ...revision,
    components: {
      messages: {
        A: tagged('A'),
        B: { payload: { $ref: '#/components/schemas/B' } },
      },
      schemas: { B: tagged('B').payload },
    },
  };

  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      { before, after, rows: [eventsRow('receive')] },
      ['artifact'],
    );
    expect(details.artifact?.decision, JSON.stringify(details.artifact)).toBe(
      'pass',
    );
    expectSelectionDefinitions(rows[0].findings, [
      { path: '/components/messages/B' },
    ]);
  });
}, 120_000);

it('reconciles nested schema definitions of an added inline message', async () => {
  const fixture = (expanded: boolean) =>
    contract(
      {
        events: {
          address: 'events',
          messages: {
            A: { payload: { $ref: '#/components/schemas/A' } },
            ...(expanded && {
              B: { payload: { $ref: '#/components/schemas/B' } },
            }),
          },
        },
      },
      { subscribe: operation('receive', 'events') },
      {
        schemas: {
          A: tagged('A').payload,
          ...(expanded && {
            B: {
              ...tagged('B').payload,
              properties: {
                ...tagged('B').payload.properties,
                detail: { $ref: '#/components/schemas/Detail' },
              },
            },
            Detail: { type: 'string' },
          }),
        },
      },
    );

  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: fixture(false),
        after: fixture(true),
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision, JSON.stringify(details.artifact)).toBe(
      'pass',
    );
    expectSelectionDefinitions(rows[0].findings, [
      { path: '/components/schemas/B' },
      { path: '/components/schemas/Detail' },
    ]);
  });
}, 120_000);

function firstMessageDefinitions(
  components?: Document,
  expanded = components !== undefined,
) {
  return contract(
    {
      events: {
        address: 'events',
        messages: {
          A: tagged('A'),
          ...(expanded && {
            B: { $ref: '#/components/messages/B' },
          }),
        },
      },
    },
    { subscribe: operation('receive', 'events') },
    components,
  );
}

const firstVariantDefinitions = {
  messages: { B: { payload: { $ref: '#/components/schemas/B' } } },
  schemas: { B: tagged('B').payload },
};

it('reconciles a first components map covered by the selected message', async () => {
  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: firstMessageDefinitions(),
        after: firstMessageDefinitions(firstVariantDefinitions),
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision, JSON.stringify(details.artifact)).toBe(
      'pass',
    );
    expectSelectionDefinitions(rows[0].findings, [
      { path: '/components', nativeAction: 'add' },
    ]);
  });
}, 120_000);

it('retains definition evidence when the receiver removes a referenced variant', async () => {
  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: firstMessageDefinitions(firstVariantDefinitions),
        after: firstMessageDefinitions(),
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision).toBe('fail');
    expect(details.artifact?.unattributed).toEqual([]);
    expectSelectionDefinitions(
      rows[0].findings,
      [{ path: '/components', nativeAction: 'remove' }],
      { classification: 'breaking', semanticResult: 'incompatible' },
    );
  });
}, 120_000);

it('reconciles a first messages map while preserving unrelated schema additions', async () => {
  const kept = { Kept: { type: 'string' } };
  const before = firstMessageDefinitions({ schemas: kept }, false);
  const revision = (unused: boolean) =>
    firstMessageDefinitions({
      ...firstVariantDefinitions,
      schemas: {
        ...kept,
        ...firstVariantDefinitions.schemas,
        ...(unused && { Unused: { type: 'boolean' } }),
      },
    });

  await installedComparison(async (compare) => {
    for (const unused of [false, true]) {
      const { details, rows } = await compare(
        { before, after: revision(unused), rows: [eventsRow('receive')] },
        ['artifact'],
      );
      expect(details.artifact?.decision, JSON.stringify(details.artifact)).toBe(
        unused ? 'fail' : 'pass',
      );
      expect(details.artifact?.unattributed).toEqual(
        unused
          ? [
              expect.objectContaining({
                path: '/components/schemas/Unused',
                classificationSource: 'native',
                classification: 'unclassified',
              }),
            ]
          : [],
      );
      expectSelectionDefinitions(rows[0].findings, [
        { path: '/components/messages' },
        { path: '/components/schemas/B' },
      ]);
    }
  });
}, 120_000);

it('preserves a first components map that also contains an unused definition', async () => {
  const revision = firstMessageDefinitions({
    ...firstVariantDefinitions,
    schemas: {
      ...firstVariantDefinitions.schemas,
      Unused: { type: 'boolean' },
    },
  });

  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: firstMessageDefinitions(),
        after: revision,
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.unattributed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: '/components',
          classificationSource: 'native',
        }),
      ]),
    );
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'operation-message-selection',
          classification: 'non-breaking',
        }),
      ]),
    );
  });
}, 120_000);

it('reconciles the first definitions of a newly accepted reply variant', async () => {
  const fixture = (expanded: boolean) => {
    const reply = firstMessageDefinitions(
      expanded ? firstVariantDefinitions : undefined,
    );
    return contract(
      {
        ...reply.channels,
        requests: {
          address: 'requests',
          messages: { request: tagged('request') },
        },
      },
      {
        subscribe: {
          ...operation('send', 'requests'),
          reply: { channel: { $ref: '#/channels/events' } },
        },
      },
      reply.components,
    );
  };

  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: fixture(false),
        after: fixture(true),
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision, JSON.stringify(details.artifact)).toBe(
      'pass',
    );
    expectSelectionDefinitions(rows[0].findings, [{ path: '/components' }], {
      direction: 'receive',
      location: '/operations/subscribe/reply/messages',
    });
  });
}, 120_000);

it('reconciles a referenced header schema alongside the new message payload', async () => {
  const revision = firstMessageDefinitions({
    messages: {
      B: {
        ...firstVariantDefinitions.messages.B,
        headers: { $ref: '#/components/schemas/BHeaders' },
      },
    },
    schemas: {
      ...firstVariantDefinitions.schemas,
      BHeaders: header(true, { type: 'string' }),
    },
  });

  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: firstMessageDefinitions(),
        after: revision,
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision, JSON.stringify(details.artifact)).toBe(
      'pass',
    );
    expect(details.artifact?.unattributed).toEqual([]);
    expectSelectionDefinitions(rows[0].findings, [{ path: '/components' }]);
  });
}, 120_000);

it('reconciles a reference reached through a supported payload format wrapper', async () => {
  const fixture = (expanded: boolean) =>
    contract(
      {
        events: {
          address: 'events',
          messages: {
            A: { ...tagged('A'), headers: tagged('A').payload },
            ...(expanded && { B: { $ref: '#/components/messages/B' } }),
          },
        },
      },
      { subscribe: operation('receive', 'events') },
      expanded
        ? {
            ...firstVariantDefinitions,
            messages: {
              B: {
                headers: tagged('B').payload,
                payload: {
                  schemaFormat: 'application/schema+json;version=draft-07',
                  schema: { $ref: '#/components/schemas/B' },
                },
              },
            },
          }
        : undefined,
    );

  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: fixture(false),
        after: fixture(true),
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision, JSON.stringify(details.artifact)).toBe(
      'pass',
    );
    expect(details.artifact?.unattributed).toEqual([]);
    expectSelectionDefinitions(rows[0].findings, [{ path: '/components' }]);
  });
}, 120_000);

function selectedAlias(
  name: string,
  {
    address = 'events',
    parserId,
    duplicate,
  }: {
    address?: string;
    parserId?: string;
    duplicate?: boolean;
  } = {},
) {
  return contract(
    {
      events: {
        address,
        messages: {
          [name]: { $ref: '#/components/messages/X' },
          ...(duplicate && { another: { $ref: '#/components/messages/X' } }),
        },
      },
    },
    {
      subscribe: operation('receive', 'events', duplicate ? undefined : [name]),
    },
    {
      messages: {
        X: {
          ...tagged('X'),
          ...(parserId !== undefined && {
            'x-parser-unique-object-id': parserId,
          }),
        },
      },
    },
  );
}

it('accepts a selected alias rename with an unchanged component message', async () => {
  await installedComparison(async (compare) => {
    const { rows, details } = await compare(
      {
        before: selectedAlias('A'),
        after: selectedAlias('B'),
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision, JSON.stringify(details.artifact)).toBe(
      'pass',
    );
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'subscribe',
          classification: 'non-breaking',
          ruleId: 'operation-message-selection',
          nativeEdits: expect.arrayContaining([
            expect.objectContaining({
              path: '/components/messages/X/x-parser-unique-object-id',
              before: 'A',
              after: 'B',
            }),
          ]),
        }),
      ]),
    );
  });
}, 120_000);

it('reports breaking changes to referenced variants with their one-sided native evidence', async () => {
  await installedComparison(async (compare) => {
    const cases = [
      {
        direction: 'send',
        before: referencedVariants('send', ['A', 'B']),
        after: referencedVariants('send', ['A', 'B', 'C']),
        path: '/components/schemas/C',
        action: 'add',
      },
      {
        direction: 'send',
        before: referencedMessages('send', ['A']),
        after: referencedMessages('send', ['A', 'B']),
        path: '/components/messages/B',
        action: 'add',
      },
      {
        direction: 'receive',
        before: referencedVariants('receive', ['A', 'B', 'C']),
        after: referencedVariants('receive', ['A', 'B']),
        path: '/components/schemas/C',
        action: 'remove',
      },
      {
        direction: 'receive',
        before: referencedMessages('receive', ['A', 'B']),
        after: referencedMessages('receive', ['A']),
        path: '/components/messages/B',
        action: 'remove',
      },
    ] as const;
    for (const { direction, before, after, path, action } of cases) {
      const { details, rows } = await compare(
        { before, after, rows: [eventsRow(direction)] },
        ['artifact'],
      );
      expect(details.artifact?.decision).toBe('fail');
      expect(details.artifact?.unattributed).toEqual([]);
      expect(rows[0].findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            operation: 'subscribe',
            direction,
            classification: 'breaking',
            semanticResult: 'incompatible',
            nativeEdits: expect.arrayContaining([
              expect.objectContaining({ path, nativeAction: action }),
            ]),
          }),
        ]),
      );
    }
  });
}, 120_000);

it('accepts a receiver selecting another already defined branch', async () => {
  await installedComparison(async (compare) => {
    const { details, rows } = await compare(
      {
        before: referencedVariants('receive', ['A', 'B'], ['A', 'B', 'C']),
        after: referencedVariants('receive', ['A', 'B', 'C']),
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision).toBe('pass');
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          classification: 'non-breaking',
          schemaPath: '/oneOf',
          nativeEdits: expect.not.arrayContaining([
            expect.objectContaining({ path: '/components/schemas/C' }),
          ]),
        }),
      ]),
    );

    const withUnused = await compare(
      {
        before: referencedVariants('receive', ['A', 'B'], ['A', 'B', 'C']),
        after: referencedVariants(
          'receive',
          ['A', 'B', 'C'],
          ['A', 'B', 'C', 'Unused'],
        ),
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(withUnused.details.artifact?.decision).toBe('fail');
    expect(withUnused.details.artifact?.unattributed).toEqual([
      expect.objectContaining({
        path: '/components/schemas/Unused',
        classificationSource: 'native',
        classification: 'unclassified',
      }),
    ]);
  });
}, 120_000);

const parserAliasPath = '/components/messages/X/x-parser-unique-object-id';

it('retains authored IDs, ambiguous aliases and independent address breaks', async () => {
  await installedComparison(async (compare) => {
    const cases = [
      {
        before: selectedAlias('A', { parserId: 'A' }),
        after: selectedAlias('B', { parserId: 'B' }),
      },
      {
        before: selectedAlias('A', { duplicate: true }),
        after: selectedAlias('B', { duplicate: true }),
      },
    ];
    for (const { before, after } of cases) {
      const { details } = await compare(
        { before, after, rows: [eventsRow('receive')] },
        ['artifact'],
      );
      expect(details.artifact?.decision).toBe('fail');
      expect(details.artifact?.unattributed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: parserAliasPath,
            classification: 'unclassified',
            classificationSource: 'native',
          }),
        ]),
      );
    }
    const { details, rows } = await compare(
      {
        before: selectedAlias('A'),
        after: selectedAlias('B', { address: 'events.v2' }),
        rows: [eventsRow('receive')],
      },
      ['artifact'],
    );
    expect(details.artifact?.decision).toBe('fail');
    expect(details.artifact?.unattributed).toEqual([]);
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: '/channels/events/address',
          nativeClassification: 'breaking',
          classification: 'breaking',
        }),
        expect.objectContaining({
          classification: 'non-breaking',
          ruleId: 'operation-message-selection',
          nativeEdits: expect.arrayContaining([
            expect.objectContaining({ path: parserAliasPath }),
          ]),
        }),
      ]),
    );
  });
}, 120_000);

it('retains deliberate unclassified overrides on reconciled component paths', async () => {
  const keys = [
    '/components/schemas/C',
    '/components/messages/B',
    parserAliasPath,
  ];
  const fixtures = [
    [
      referencedVariants('receive', ['A', 'B']),
      referencedVariants('receive', ['A', 'B', 'C']),
    ],
    [
      referencedMessages('receive', ['A']),
      referencedMessages('receive', ['A', 'B']),
    ],
    [selectedAlias('A'), selectedAlias('B')],
  ];
  const rule = {
    add: 'unclassified',
    edit: 'unclassified',
    remove: 'unclassified',
  };
  await installedComparison(
    async (compare) => {
      for (const [index, [before, after]] of fixtures.entries()) {
        const { details, rows } = await compare(
          { before, after, rows: [eventsRow('receive')] },
          ['artifact'],
        );
        expect(details.artifact?.decision, keys[index]).toBe('fail');
        expect([
          ...rows[0].findings,
          ...(details.artifact?.unattributed ?? []),
        ]).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              path: keys[index],
              classification: 'unclassified',
              classificationSource: 'override',
            }),
          ]),
        );
      }
    },
    // The native diff requires a classifier at every prefix of an override path.
    Object.fromEntries(
      [
        '/components/schemas',
        '/components/messages',
        '/components/messages/X',
        ...keys,
      ].map((key) => [key, rule]),
    ),
  );
}, 120_000);

it('reconciles a new schema map shared across implicit receivers', async () => {
  const channelNames = ['a', 'b'];
  const operations = Object.fromEntries(
    channelNames.map((name) => [name, operation('receive', name)]),
  );
  const messages = { Constant: tagged('constant') };
  function fixture(expanded: boolean, { reply = false, unused = false } = {}) {
    const channels = Object.fromEntries(
      channelNames.map((name) => [
        name,
        {
          address: name,
          messages: {
            A: tagged('A'),
            ...(expanded && {
              B: { payload: { $ref: '#/components/schemas/' + name } },
            }),
          },
        },
      ]),
    );
    return contract(
      {
        ...channels,
        ...(reply && {
          requests: { address: 'requests', messages: { A: tagged('request') } },
        }),
      },
      {
        ...operations,
        ...(reply && {
          b: {
            ...operation('send', 'requests'),
            reply: { channel: { $ref: '#/channels/b' } },
          },
        }),
      },
      {
        messages,
        ...(expanded && {
          schemas: {
            ...Object.fromEntries(
              channelNames.map((name) => [name, tagged('B').payload]),
            ),
            ...(unused && { Unused: tagged('unused').payload }),
          },
        }),
      },
    );
  }

  await installedComparison(async (compare) => {
    const targets = channelNames.map((name) => ({
      id: name,
      channel: name,
      operation: name,
      direction: 'receive' as const,
    }));
    for (const reply of [false, true]) {
      const { rows, details } = await compare(
        {
          before: fixture(false, { reply }),
          after: fixture(true, { reply }),
          rows: targets,
        },
        ['artifact'],
      );
      expect(details.artifact?.decision, JSON.stringify(details.artifact)).toBe(
        'pass',
      );
      expect(details.artifact?.unattributed).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: '/components/schemas' }),
        ]),
      );
      for (const row of rows) {
        expectSelectionDefinitions(
          row.findings,
          [{ path: '/components/schemas' }],
          {
            operation: row.operation,
            location:
              reply && row.operation === 'b'
                ? '/operations/b/reply/messages'
                : '/operations/' + row.operation + '/messages',
          },
        );
      }
    }

    const withUnused = await compare(
      {
        before: fixture(false),
        after: fixture(true, { unused: true }),
        rows: targets,
      },
      ['artifact'],
    );
    expect(withUnused.details.artifact?.decision).toBe('fail');
    expect(withUnused.details.artifact?.unattributed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: '/components/schemas',
          classification: 'unclassified',
          classificationSource: 'native',
        }),
      ]),
    );
  });
}, 120_000);

function mixedSelection(
  direction: Direction,
  tags: Record<string, string>,
  explicit = false,
) {
  const names = Object.keys(tags);
  return contract(
    {
      events: {
        address: 'events',
        messages: Object.fromEntries(
          names.map((name) => [
            name,
            { $ref: '#/components/messages/' + name },
          ]),
        ),
      },
    },
    { subscribe: operation(direction, 'events', explicit ? names : undefined) },
    {
      messages: Object.fromEntries(
        names.map((name) => [
          name,
          {
            payload: {
              type: 'object',
              required: ['event'],
              properties: { event: { type: 'string', const: tags[name] } },
            },
          },
        ]),
      ),
    },
  );
}

it('fails an implicit sender with a distinct new event alongside an ambiguous replacement', async () => {
  await installedComparison(
    async (compare) => {
      const { details, rows } = await compare(
        {
          before: mixedSelection('send', { A: 'A' }),
          after: mixedSelection('send', { B: 'A', C: 'C' }),
          rows: [eventsRow('send')],
        },
        ['artifact'],
      );
      expect(details.artifact?.decision).toBe('fail');
      expectIndependentSelectionBreak(rows[0].findings, 'send');
      expect(rows[0].findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ruleId: 'operation-message-selection',
            semanticResult: 'unknown',
            classification: 'unclassified',
            action: 'warn',
            nativeEdits: expect.arrayContaining([
              expect.objectContaining({ path: '/components/messages/B' }),
            ]),
          }),
        ]),
      );
    },
    undefined,
    'warn',
  );
}, 120_000);

function expectIndependentSelectionBreak(
  findings: Document[],
  direction: Direction,
) {
  const selectionBreak = findings.find(
    (finding) =>
      finding.ruleId === 'operation-message-selection' &&
      finding.semanticResult === 'incompatible',
  );
  expect(selectionBreak).toMatchObject({
    operation: 'subscribe',
    direction,
    classification: 'breaking',
    action: 'fail',
    nativeEdits: expect.arrayContaining([
      expect.objectContaining({ path: '/components/messages/C' }),
    ]),
  });
  expect(selectionBreak?.nativeEdits).not.toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: '/components/messages/A' }),
    ]),
  );
  expect(selectionBreak?.nativeEdits).not.toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: '/components/messages/B' }),
    ]),
  );
}

it('fails on the independent event break when the overlapping event is overridden', async () => {
  const rule = {
    add: 'non-breaking',
    remove: 'non-breaking',
    edit: 'non-breaking',
  };
  await installedComparison(
    async (compare) => {
      for (const explicit of [false, true]) {
        for (const direction of directions) {
          const single = mixedSelection(direction, { A: 'A' }, explicit);
          const multiple = mixedSelection(
            direction,
            { B: 'A', C: 'C' },
            explicit,
          );
          const [before, after] =
            direction === 'send' ? [single, multiple] : [multiple, single];
          const { details, rows } = await compare(
            { before, after, rows: [eventsRow(direction)] },
            ['artifact'],
          );
          expect(
            details.artifact?.decision,
            `${direction} explicit=${explicit}`,
          ).toBe('fail');
          expectIndependentSelectionBreak(rows[0].findings, direction);
          expect(rows[0].findings).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                path: '/components/messages/B',
                classificationSource: 'override',
                classification: 'non-breaking',
                action: 'pass',
              }),
              expect.objectContaining({
                ruleId: 'operation-message-selection',
                semanticResult: 'unknown',
                classification: 'unclassified',
                action: 'warn',
                nativeEdits: expect.arrayContaining([
                  expect.objectContaining({ path: '/components/messages/A' }),
                ]),
              }),
            ]),
          );
        }
      }
    },
    { '/components/messages': rule, '/components/messages/B': rule },
    'warn',
  );
}, 120_000);
