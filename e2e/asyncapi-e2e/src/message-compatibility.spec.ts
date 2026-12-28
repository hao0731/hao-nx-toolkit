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
  })[];
};
type Compare = (pair: Pair, modes: Mode[]) => Promise<CliResult>;

async function installedComparison(run: (compare: Compare) => Promise<void>) {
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
      (workspace: unknown) =>
        run((pair, modes) => comparePair(workspace, pair, modes)),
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
