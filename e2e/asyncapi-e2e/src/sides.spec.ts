import { execa } from 'execa';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const packageRoot = new URL('../../../packages/asyncapi/', import.meta.url);
const workspaceHelper = new URL(
  '../../../tools/asyncapi-benchmark/workspace.mjs',
  import.meta.url,
);

type Direction = 'send' | 'receive';
type Document = Record<string, unknown>;
type Comparison = {
  rows: { findings: Document[]; preview: Document[] }[];
  details: { artifact: { decision: string } };
};

const ref = (path: string) => ({ $ref: '#' + path });
const allow = {
  add: 'non-breaking',
  remove: 'non-breaking',
  edit: 'non-breaking',
} as const;

function tagged(kind: string) {
  return {
    type: 'object',
    required: ['kind'],
    properties: { kind: { type: 'string', const: kind } },
  };
}

async function compare(
  before: Document,
  after: Document,
  direction: Direction,
  overridePaths: readonly string[],
  {
    unclassified,
    overrideAsUnclassified = false,
    unclassifiedOverridePaths = [],
    shadow = true,
  }: {
    unclassified?: 'warn';
    overrideAsUnclassified?: boolean;
    unclassifiedOverridePaths?: readonly string[];
    shadow?: boolean;
  } = {},
): Promise<Comparison> {
  const temporary = await mkdtemp(join(tmpdir(), 'asyncapi-sides-'));
  try {
    const archive = join(temporary, 'asyncapi.tgz');
    await execa('pnpm', ['pack', '--out', archive], { cwd: packageRoot });
    const { withInstalledWorkspace, comparePair } = await import(
      workspaceHelper.href
    );
    const document = (contract: Document) => ({
      asyncapi: '3.0.0',
      info: { title: 'Events', version: '1.0.0' },
      ...contract,
    });
    return await withInstalledWorkspace(
      {
        reference: archive,
        nxVersion: process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0',
      },
      async (workspace: {
        root: string;
        nx(args: string[]): Promise<unknown>;
      }) => {
        await writeFile(
          join(workspace.root, 'overrides.json'),
          JSON.stringify(
            Object.fromEntries(
              overridePaths.map((path) => [
                path,
                (overrideAsUnclassified && path.startsWith('/operations')) ||
                unclassifiedOverridePaths.includes(path)
                  ? {
                      add: 'unclassified',
                      remove: 'unclassified',
                      edit: 'unclassified',
                    }
                  : allow,
              ]),
            ),
          ),
        );
        return comparePair(
          {
            ...workspace,
            nx: (args: string[]) =>
              workspace.nx(
                args
                  .filter((arg) => shadow || arg !== '--shadow=true')
                  .map((arg) =>
                    unclassified && arg === '--policy.unclassified=error'
                      ? '--policy.unclassified=warn'
                      : arg,
                  )
                  .concat(
                    overridePaths.length &&
                      args.includes('compatibility-events:breaking')
                      ? ['--overrideFile=overrides.json']
                      : [],
                  ),
              ),
          },
          {
            before: document(before),
            after: document(after),
            rows: [
              {
                id: 'exchange',
                operation: 'exchange',
                direction,
                channel: 'events',
              },
            ],
          },
          ['artifact'],
        );
      },
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function selectedMessage(
  kind: string,
  action: 'send' | 'receive',
  alias = kind,
  explicit = true,
) {
  return {
    components: { messages: { [kind]: { payload: tagged(kind) } } },
    channels: {
      events: {
        address: 'events',
        messages: { [alias]: ref('/components/messages/' + kind) },
      },
    },
    operations: {
      exchange: {
        action,
        channel: ref('/channels/events'),
        ...(explicit && {
          messages: [ref('/channels/events/messages/' + alias)],
        }),
      },
    },
  };
}

function taggedSelection(
  direction: Direction,
  explicit: boolean,
  reply: boolean,
  messages: readonly string[],
  unresolved = false,
): Document {
  const use = {
    channel: ref('/channels/events'),
    ...(explicit && { messages: [ref('/channels/events/messages/A')] }),
  };
  return {
    components: {
      messages: Object.fromEntries(
        messages.map((kind) => {
          const payload = tagged(kind);
          return [
            kind,
            {
              payload:
                unresolved && kind === 'C'
                  ? {
                      ...payload,
                      properties: { kind: { type: 'string', pattern: '^C$' } },
                    }
                  : payload,
            },
          ];
        }),
      ),
    },
    channels: {
      events: {
        address: 'events',
        messages: Object.fromEntries(
          messages.map((kind) => [kind, ref('/components/messages/' + kind)]),
        ),
      },
      ...(reply && {
        requests: {
          address: 'requests',
          messages: { request: { payload: { type: 'string' } } },
        },
      }),
    },
    operations: {
      exchange: reply
        ? {
            action: direction === 'send' ? 'receive' : 'send',
            channel: ref('/channels/requests'),
            reply: use,
          }
        : { action: direction, ...use },
    },
  };
}

function selectionListTransition(
  direction: Direction,
  reply: boolean,
  wildcard: boolean,
  extra = false,
) {
  const explicit = taggedSelection(direction, true, reply, ['A', 'B']);
  const implicit = taggedSelection(
    direction,
    false,
    reply,
    extra ? ['A', 'B', 'C'] : ['A', 'B'],
  );
  const [before, after] =
    direction === 'send' ? [explicit, implicit] : [implicit, explicit];
  const base = '/operations/' + (wildcard ? '*' : 'exchange');
  const use = base + (reply ? '/reply' : '');
  return {
    before,
    after,
    path: '/operations/exchange' + (reply ? '/reply' : '') + '/messages',
    rules: [...new Set(['/operations', base, use, use + '/messages'])],
  };
}

it.each([
  {
    use: 'primary',
    direction: 'send',
    nativeAction: 'remove',
    wildcard: false,
    classification: 'non-breaking',
    decision: 'pass',
  },
  {
    use: 'primary',
    direction: 'receive',
    nativeAction: 'add',
    wildcard: true,
    classification: 'non-breaking',
    decision: 'pass',
  },
  {
    use: 'reply',
    direction: 'send',
    nativeAction: 'remove',
    wildcard: true,
    classification: 'unclassified',
    decision: 'warn',
  },
  {
    use: 'reply',
    direction: 'receive',
    nativeAction: 'add',
    wildcard: false,
    classification: 'non-breaking',
    decision: 'pass',
  },
] as const)(
  'honors whole-list $nativeAction for a $use $direction selection and reports $decision',
  async ({
    use,
    direction,
    nativeAction,
    wildcard,
    classification,
    decision,
  }) => {
    const { before, after, path, rules } = selectionListTransition(
      direction,
      use === 'reply',
      wildcard,
    );
    const selection = {
      operation: 'exchange',
      direction,
      ruleId: 'operation-message-selection',
    };
    const unmodified = await compare(before, after, direction, []);
    expect(unmodified.details.artifact.decision).toBe('fail');
    expect(unmodified.rows[0].findings).toEqual([
      expect.objectContaining({
        ...selection,
        classification: 'breaking',
        semanticResult: 'incompatible',
        action: 'fail',
      }),
    ]);

    const { rows, details } = await compare(
      before,
      after,
      direction,
      rules,
      decision === 'warn'
        ? { unclassified: 'warn', overrideAsUnclassified: true }
        : undefined,
    );
    expect(details.artifact.decision).toBe(decision);
    const native = {
      path,
      nativeAction,
      overrideClassification: classification,
    };
    const active = {
      path,
      classification,
      classificationSource: 'override',
      action: decision,
    };
    expect(rows[0].findings).toEqual([
      expect.objectContaining({
        ...selection,
        ...active,
        ...native,
        semanticResult: 'incompatible',
        nativeEdits: [expect.objectContaining(native)],
      }),
    ]);
    expect(rows[0].preview).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ...selection,
          location: path,
          active: [active],
          proposed: { classification: 'breaking', action: 'fail' },
          native: [expect.objectContaining({ ...native, applicable: true })],
        }),
      ]),
    );
  },
  120_000,
);

it('requires a separate override for a genuinely added channel variant', async () => {
  const { before, after, path, rules } = selectionListTransition(
    'send',
    false,
    false,
    true,
  );
  const member = '/components/messages/C';
  const withoutMemberOverride = await compare(before, after, 'send', rules);
  expect(withoutMemberOverride.details.artifact.decision).toBe('fail');
  expect(withoutMemberOverride.rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path,
        classificationSource: 'override',
        action: 'pass',
      }),
      expect.objectContaining({
        ruleId: 'operation-message-selection',
        direction: 'send',
        classification: 'breaking',
        semanticResult: 'incompatible',
        action: 'fail',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({ path: member, nativeAction: 'add' }),
        ]),
      }),
    ]),
  );

  const withMemberOverride = await compare(before, after, 'send', [
    ...rules,
    '/components/messages',
    member,
  ]);
  expect(withMemberOverride.details.artifact.decision).toBe('pass');
}, 120_000);

it.each([
  { channel: ['A'], unclassified: undefined, action: 'fail' },
  { channel: ['A', 'B'], unclassified: 'warn', action: 'warn' },
] as const)(
  'keeps a newly added unresolved sender variant under review ($action)',
  async ({ channel, unclassified, action }) => {
    const path = '/operations/exchange/messages';
    const { rows, details } = await compare(
      taggedSelection('send', true, false, channel, true),
      taggedSelection('send', false, false, [...channel, 'C'], true),
      'send',
      ['/operations', '/operations/exchange', path],
      { unclassified },
    );

    expect(details.artifact.decision).toBe(action);
    expect(rows[0].findings).toHaveLength(2);
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path,
          classificationSource: 'override',
          nativeAction: 'remove',
          action: 'pass',
        }),
        expect.objectContaining({
          direction: 'send',
          ruleId: 'operation-message-selection',
          semanticResult: 'unknown',
          classification: 'unclassified',
          action,
          nativeEdits: expect.arrayContaining([
            expect.objectContaining({
              path: '/components/messages/C',
              nativeAction: 'add',
            }),
          ]),
        }),
      ]),
    );
    const unresolved = rows[0].preview.find(
      ({ proposed }) =>
        (proposed as { classification: string }).classification ===
        'unclassified',
    );
    expect(unresolved).toMatchObject({
      ruleId: 'operation-message-selection',
      proposed: { classification: 'unclassified', action },
      native: expect.arrayContaining([
        expect.objectContaining({ path: '/components/messages/C' }),
      ]),
    });
    expect(unresolved?.native).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ path })]),
    );
  },
  120_000,
);

it.each([
  { side: 'primary', direction: 'send', nativeAction: 'remove' },
  { side: 'primary', direction: 'receive', nativeAction: 'add' },
  { side: 'reply', direction: 'send', nativeAction: 'remove' },
  { side: 'reply', direction: 'receive', nativeAction: 'add' },
] as const)(
  'retains one whole-list override for both $side $direction verdicts on an unchanged channel',
  async ({ side, direction, nativeAction }) => {
    const reply = side === 'reply';
    const operationPath = '/operations/exchange';
    const use = operationPath + (reply ? '/reply' : '');
    const path = use + '/messages';
    const rules = [...new Set(['/operations', operationPath, use, path])];
    const explicit = taggedSelection(
      direction,
      true,
      reply,
      ['A', 'B', 'C'],
      true,
    );
    const implicit = taggedSelection(
      direction,
      false,
      reply,
      ['A', 'B', 'C'],
      true,
    );
    const [before, after] =
      direction === 'send' ? [explicit, implicit] : [implicit, explicit];
    const { rows, details } = await compare(before, after, direction, rules);
    const active = {
      path,
      classification: 'non-breaking',
      classificationSource: 'override',
      action: 'pass',
    };

    expect(details.artifact.decision).toBe('pass');
    expect(rows[0].findings).toEqual([
      expect.objectContaining({
        ...active,
        ruleId: 'operation-message-selection',
        nativeAction,
      }),
    ]);
    expect(rows[0].preview).toEqual(
      expect.arrayContaining(
        ['breaking', 'unclassified'].map((classification) =>
          expect.objectContaining({
            location: path,
            ruleId: 'operation-message-selection',
            active: [active],
            proposed: { classification, action: 'fail' },
            native: [
              expect.objectContaining({
                path,
                nativeAction,
                overrideClassification: 'non-breaking',
                applicable: true,
              }),
            ],
          }),
        ),
      ),
    );

    if (side === 'primary' && direction === 'send') {
      const ordinary = await compare(before, after, direction, rules, {
        shadow: false,
      });
      expect(ordinary.details.artifact.decision).toBe('pass');
      expect(ordinary.rows[0].findings).toEqual(rows[0].findings);
      expect(ordinary.rows[0].preview).toEqual([]);

      const unmodified = await compare(before, after, direction, []);
      expect(unmodified.details.artifact.decision).toBe('fail');
      expect(unmodified.rows[0].findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path,
            classificationSource: 'native',
            semanticResult: 'incompatible',
            action: 'fail',
          }),
        ]),
      );
    }
  },
  120_000,
);

it('warns about a newly accepted unresolved reply variant outside a whole-list override', async () => {
  const path = '/operations/exchange/reply/messages';
  const { rows, details } = await compare(
    taggedSelection('receive', true, true, ['A'], true),
    taggedSelection('receive', false, true, ['A', 'C'], true),
    'receive',
    ['/operations', '/operations/exchange', '/operations/exchange/reply', path],
    { unclassified: 'warn', overrideAsUnclassified: true },
  );

  expect(details.artifact.decision).toBe('warn');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path,
        classificationSource: 'override',
        nativeAction: 'remove',
        action: 'warn',
      }),
      expect.objectContaining({
        direction: 'receive',
        ruleId: 'operation-message-selection',
        semanticResult: 'unknown',
        classificationSource: 'payload-analyzer',
        classification: 'unclassified',
        action: 'warn',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({
            path: '/components/messages/C',
            nativeAction: 'add',
          }),
        ]),
      }),
    ]),
  );
}, 120_000);

it('keeps a definitive native reply removal outside an overridden mixed selection', async () => {
  const path = '/operations/exchange/reply/messages';
  const member = '/channels/events/messages/C';
  const { rows, details } = await compare(
    taggedSelection('receive', false, true, ['A', 'B', 'C'], true),
    taggedSelection('receive', true, true, ['A', 'B'], true),
    'receive',
    ['/operations', '/operations/exchange', '/operations/exchange/reply', path],
    { unclassified: 'warn', overrideAsUnclassified: true },
  );

  expect(details.artifact.decision).toBe('fail');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path,
        classificationSource: 'override',
        nativeAction: 'add',
        semanticResult: 'incompatible',
        action: 'warn',
      }),
      expect.objectContaining({
        path: member,
        direction: 'receive',
        ruleId: 'operation-message-selection',
        semanticResult: 'unknown',
        classificationSource: 'native',
        classification: 'breaking',
        nativeAction: 'remove',
        action: 'fail',
      }),
    ]),
  );
}, 120_000);

it('keeps the native conflict for compatible sender narrowing outside a whole-list override', async () => {
  const path = '/operations/exchange/messages';
  const member = '/channels/events/messages/B';
  const { rows, details } = await compare(
    taggedSelection('send', false, false, ['A', 'B']),
    taggedSelection('send', true, false, ['A']),
    'send',
    ['/operations', '/operations/exchange', path],
  );

  expect(details.artifact.decision).toBe('fail');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path,
        classificationSource: 'override',
        nativeAction: 'add',
        action: 'pass',
      }),
      expect.objectContaining({
        path: member,
        direction: 'send',
        ruleId: 'operation-message-selection',
        semanticResult: 'compatible',
        nativeClassification: 'breaking',
        classification: 'unclassified',
        action: 'fail',
      }),
    ]),
  );
  expect(rows[0].preview).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        location: path,
        proposed: { classification: 'non-breaking', action: 'pass' },
        native: [
          expect.objectContaining({
            path,
            nativeAction: 'add',
            overrideClassification: 'non-breaking',
            applicable: true,
          }),
        ],
      }),
    ]),
  );
}, 120_000);

it('rejects an incompatible sender selection replacement when only the removed message is overridden', async () => {
  const { rows, details } = await compare(
    selectedMessage('A', 'send'),
    selectedMessage('B', 'send'),
    'send',
    ['/components/messages', '/components/messages/A'],
  );

  expect(details.artifact.decision).toBe('fail');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'exchange',
        direction: 'send',
        ruleId: 'operation-message-selection',
        classification: 'non-breaking',
        classificationSource: 'override',
        nativeAction: 'remove',
        path: '/components/messages/A',
        action: 'pass',
      }),
      expect.objectContaining({
        operation: 'exchange',
        direction: 'send',
        ruleId: 'operation-message-selection',
        classification: 'breaking',
        action: 'fail',
        semanticResult: 'incompatible',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({
            path: '/components/messages/B',
            nativeAction: 'add',
          }),
        ]),
      }),
    ]),
  );
}, 120_000);

function referencedSchema(
  kind: string,
  action: Direction,
  shape: 'direct' | 'nested' | 'oneOf' | 'anyOf',
  field: 'payload' | 'headers' = 'payload',
  reply = false,
) {
  const schema = ref('/components/schemas/' + kind);
  const data =
    shape === 'direct'
      ? schema
      : shape === 'nested'
        ? {
            type: 'object',
            required: ['details'],
            properties: { details: schema },
          }
        : {
            ...(field === 'headers' && { type: 'object' }),
            [shape]: [ref('/components/schemas/Stable'), schema],
          };
  return {
    components: { schemas: { Stable: tagged('Stable'), [kind]: tagged(kind) } },
    channels: {
      events: {
        address: 'events',
        messages: { event: { payload: { type: 'string' }, [field]: data } },
      },
      ...(reply && {
        requests: {
          address: 'requests',
          messages: { request: { payload: { type: 'string' } } },
        },
      }),
    },
    operations: {
      exchange: reply
        ? {
            action: action === 'send' ? 'receive' : 'send',
            channel: ref('/channels/requests'),
            reply: { channel: ref('/channels/events') },
          }
        : { action, channel: ref('/channels/events') },
    },
  };
}

it('rejects a oneOf replacement when only the removed branch is overridden', async () => {
  const { rows, details } = await compare(
    referencedSchema('A', 'send', 'oneOf'),
    referencedSchema('B', 'send', 'oneOf'),
    'send',
    ['/components/schemas', '/components/schemas/A'],
  );

  expect(details.artifact.decision).toBe('fail');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'exchange',
        ruleId: 'payload-composition-changed',
        classificationSource: 'override',
        nativeAction: 'remove',
        path: '/components/schemas/A',
        action: 'pass',
      }),
      expect.objectContaining({
        operation: 'exchange',
        direction: 'send',
        schemaPath: '/oneOf',
        ruleId: 'payload-composition-changed',
        semanticResult: 'incompatible',
        classification: 'breaking',
        action: 'fail',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({
            path: '/components/schemas/B',
            nativeAction: 'add',
          }),
        ]),
      }),
    ]),
  );
}, 120_000);

it('rejects a nested reply header replacement when only the new schema is overridden', async () => {
  const { rows, details } = await compare(
    referencedSchema('A', 'receive', 'nested', 'headers', true),
    referencedSchema('B', 'receive', 'nested', 'headers', true),
    'receive',
    ['/components/schemas', '/components/schemas/B'],
  );

  expect(details.artifact.decision).toBe('fail');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'exchange',
        direction: 'receive',
        ruleId: 'message-headers-const-changed',
        classificationSource: 'override',
        nativeAction: 'add',
        path: '/components/schemas/B',
        action: 'pass',
      }),
      expect.objectContaining({
        operation: 'exchange',
        direction: 'receive',
        location:
          '/operations/exchange/reply/channel/messages/event/headers/properties/details/properties/kind/const',
        ruleId: 'message-headers-const-changed',
        semanticResult: 'incompatible',
        classification: 'breaking',
        action: 'fail',
        counterexample: { details: { kind: 'A' } },
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({
            path: '/components/schemas/A',
            nativeAction: 'remove',
          }),
        ]),
      }),
    ]),
  );
}, 120_000);

it('rejects loss of an implicitly selected receiver variant when its stable alias is retargeted', async () => {
  const { rows, details } = await compare(
    selectedMessage('A', 'receive', 'Event', false),
    selectedMessage('B', 'receive', 'Event', false),
    'receive',
    ['/components/messages', '/components/messages/B'],
  );

  expect(details.artifact.decision).toBe('fail');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'exchange',
        ruleId: 'operation-message-selection',
        classificationSource: 'override',
        nativeAction: 'add',
        path: '/components/messages/B',
        action: 'pass',
      }),
      expect.objectContaining({
        operation: 'exchange',
        direction: 'receive',
        ruleId: 'operation-message-selection',
        semanticResult: 'incompatible',
        classification: 'breaking',
        action: 'fail',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({
            path: '/components/messages/A',
            nativeAction: 'remove',
          }),
        ]),
      }),
    ]),
  );
}, 120_000);

it('rejects an uncovered anyOf replacement in sender headers', async () => {
  const { rows, details } = await compare(
    referencedSchema('A', 'send', 'anyOf', 'headers'),
    referencedSchema('B', 'send', 'anyOf', 'headers'),
    'send',
    ['/components/schemas', '/components/schemas/A'],
  );

  expect(details.artifact.decision).toBe('fail');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'exchange',
        ruleId: 'message-headers-composition-changed',
        classificationSource: 'override',
        nativeAction: 'remove',
        path: '/components/schemas/A',
        action: 'pass',
      }),
      expect.objectContaining({
        operation: 'exchange',
        direction: 'send',
        schemaPath: '/anyOf',
        ruleId: 'message-headers-composition-changed',
        semanticResult: 'incompatible',
        classification: 'breaking',
        action: 'fail',
      }),
    ]),
  );
}, 120_000);

it.each([
  {
    direction: 'send',
    shape: 'oneOf',
    overridden: 'B',
    nativeAction: 'add',
    ruleId: 'payload-composition-changed',
  },
  {
    direction: 'receive',
    shape: 'direct',
    overridden: 'A',
    nativeAction: 'remove',
    ruleId: 'payload-const-changed',
  },
] as const)(
  'honors the matched $nativeAction of schema $overridden for a $direction replacement',
  async ({ direction, shape, overridden, nativeAction, ruleId }) => {
    const path = '/components/schemas/' + overridden;
    const { rows, details } = await compare(
      referencedSchema('A', direction, shape),
      referencedSchema('B', direction, shape),
      direction,
      ['/components/schemas', path],
    );

    expect(details.artifact.decision).toBe('pass');
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'exchange',
          direction,
          ruleId,
          classificationSource: 'override',
          nativeAction,
          path,
          action: 'pass',
        }),
      ]),
    );
  },
  120_000,
);

it('rejects a previously declared replacement when only the removed definition is overridden', async () => {
  const before = referencedSchema('A', 'send', 'direct');
  Object.assign(before.components.schemas, { B: tagged('B') });

  const { rows, details } = await compare(
    before,
    referencedSchema('B', 'send', 'direct'),
    'send',
    ['/components/schemas', '/components/schemas/A'],
  );

  expect(details.artifact.decision).toBe('fail');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'exchange',
        ruleId: 'payload-const-changed',
        classificationSource: 'override',
        nativeAction: 'remove',
        path: '/components/schemas/A',
        action: 'pass',
      }),
      expect.objectContaining({
        operation: 'exchange',
        direction: 'send',
        ruleId: 'payload-const-changed',
        semanticResult: 'incompatible',
        classification: 'breaking',
        action: 'fail',
        counterexample: { kind: 'B' },
      }),
    ]),
  );
}, 120_000);

function patternReference(kind: string) {
  return {
    ...referencedSchema(kind, 'receive', 'direct'),
    components: {
      schemas: { [kind]: { type: 'string', pattern: '^' + kind } },
    },
  };
}

it('requires review for a replacement with unresolved pattern containment', async () => {
  const { rows, details } = await compare(
    patternReference('A'),
    patternReference('B'),
    'receive',
    ['/components/schemas', '/components/schemas/B'],
  );

  expect(details.artifact.decision).toBe('fail');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'exchange',
        ruleId: 'payload-keyword-unsupported',
        classificationSource: 'override',
        nativeAction: 'add',
        path: '/components/schemas/B',
        action: 'pass',
      }),
      expect.objectContaining({
        operation: 'exchange',
        direction: 'receive',
        schemaPath: '/pattern',
        ruleId: 'payload-keyword-unsupported',
        classification: 'unclassified',
        semanticResult: 'unknown',
        action: 'fail',
      }),
    ]),
  );
}, 120_000);

it('honors both sides when explicitly covered for an unresolved schema replacement', async () => {
  const { rows, details } = await compare(
    patternReference('A'),
    patternReference('B'),
    'receive',
    ['/components/schemas', '/components/schemas/A', '/components/schemas/B'],
  );

  expect(details.artifact.decision).toBe('pass');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'exchange',
        ruleId: 'payload-keyword-unsupported',
        classificationSource: 'override',
        action: 'pass',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({
            path: '/components/schemas/A',
            nativeAction: 'remove',
            overrideClassification: 'non-breaking',
          }),
          expect.objectContaining({
            path: '/components/schemas/B',
            nativeAction: 'add',
            overrideClassification: 'non-breaking',
          }),
        ]),
      }),
    ]),
  );
}, 120_000);

function patternSelection(
  direction: Direction,
  reply: boolean,
  members: readonly string[],
  selection?: readonly string[],
  aliases: Readonly<Record<string, string>> = {},
): Document {
  const contract = taggedSelection(direction, false, reply, members);
  const channels = contract.channels as Record<string, Document>;
  const alias = (name: string) => aliases[name] ?? name;
  channels.events.messages = Object.fromEntries(
    members.map((name) => [alias(name), ref('/components/messages/' + name)]),
  );
  const { exchange } = contract.operations as Record<string, Document>;
  const use = reply ? (exchange.reply as Document) : exchange;
  if (selection)
    use.messages = selection.map((name) =>
      ref('/channels/events/messages/' + alias(name)),
    );
  return {
    ...contract,
    components: {
      messages: Object.fromEntries(
        members.map((name) => [
          name,
          {
            payload:
              name === 'C'
                ? { type: 'number' }
                : { type: 'string', pattern: '^' + name.toLowerCase() },
          },
        ]),
      ),
    },
  };
}

it('retains an independent native removal alongside a compatible list transition', async () => {
  const path = '/operations/exchange/messages';
  const member = '/channels/events/messages/B';
  const { rows, details } = await compare(
    patternSelection('receive', false, ['A', 'B', 'C'], ['A', 'B']),
    patternSelection('receive', false, ['A', 'C']),
    'receive',
    ['/operations', '/operations/exchange', path],
    { unclassified: 'warn' },
  );

  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path,
        classificationSource: 'override',
        action: 'pass',
      }),
      expect.objectContaining({
        path: member,
        direction: 'receive',
        ruleId: 'operation-message-selection',
        semanticResult: 'unknown',
        classificationSource: 'native',
        nativeClassification: 'breaking',
        nativeAction: 'remove',
        action: 'fail',
      }),
    ]),
  );
  expect(details.artifact.decision).toBe('fail');
}, 120_000);

function aliasSelection(
  direction: Direction,
  reply: boolean,
  aliases: readonly [string, string],
  explicit: boolean,
): Document {
  const selection = explicit ? [aliases[0]] : undefined;
  const contract = patternSelection(direction, reply, aliases, selection);
  const channels = contract.channels as Record<string, Document>;
  channels.events.messages = {
    [aliases[0]]: ref('/components/messages/A'),
    [aliases[1]]: ref('/components/messages/B'),
  };
  return {
    ...contract,
    components: {
      messages: {
        A: { payload: { type: 'string', const: 'A' } },
        B: { payload: { type: 'number' } },
      },
    },
  };
}

it('narrows an implicit sender across an alias swap without parser reviews', async () => {
  const { rows, details } = await compare(
    aliasSelection('send', false, ['A', 'B'], false),
    aliasSelection('send', false, ['B', 'A'], true),
    'send',
    [],
  );

  expect(details.artifact.decision).toBe('pass');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        direction: 'send',
        ruleId: 'operation-message-selection',
        semanticResult: 'compatible',
        action: 'pass',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({
            path: '/channels/events/messages/A/payload/type',
          }),
        ]),
      }),
    ]),
  );
  expect(rows[0].findings.every(({ action }) => action === 'pass')).toBe(true);
}, 120_000);

it('applies a whole-list override to outgoing replies after an alias swap', async () => {
  const path = '/operations/exchange/reply/messages';
  const { rows, details } = await compare(
    aliasSelection('send', true, ['A', 'B'], true),
    aliasSelection('send', true, ['B', 'A'], false),
    'send',
    ['/operations', '/operations/exchange', '/operations/exchange/reply', path],
    { unclassified: 'warn' },
  );

  expect(
    rows[0].findings.filter(
      ({ ruleId }) => ruleId === 'operation-message-selection',
    ),
  ).toEqual([
    expect.objectContaining({
      path,
      classificationSource: 'override',
      nativeAction: 'remove',
      semanticResult: 'incompatible',
      action: 'pass',
    }),
  ]);
  expect(details.artifact.decision).toBe('pass');
  expect(rows[0].preview).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        location: path,
        direction: 'send',
        proposed: { classification: 'breaking', action: 'fail' },
        active: [
          expect.objectContaining({
            path,
            classificationSource: 'override',
            action: 'pass',
          }),
        ],
        native: expect.arrayContaining([
          expect.objectContaining({
            path,
            overrideClassification: 'non-breaking',
          }),
          expect.objectContaining({
            path: '/channels/events/messages/A/payload/type',
          }),
        ]),
      }),
    ]),
  );
}, 120_000);

it('keeps a proven channel alias rename compatible during sender narrowing', async () => {
  const { rows, details } = await compare(
    aliasSelection('send', false, ['A', 'B'], false),
    aliasSelection('send', false, ['First', 'Second'], true),
    'send',
    [],
  );

  expect(details.artifact.decision).toBe('pass');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        ruleId: 'operation-message-selection',
        semanticResult: 'compatible',
        action: 'pass',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({
            path: '/channels/events/messages/A',
            nativeAction: 'remove',
          }),
          expect.objectContaining({
            path: '/channels/events/messages/First',
            nativeAction: 'add',
          }),
        ]),
      }),
    ]),
  );
}, 120_000);

function addedAliasSelection() {
  const contract = aliasSelection('send', false, ['B', 'C'], false);
  const channels = contract.channels as Record<string, Document>;
  const components = contract.components as {
    messages: Record<string, Document>;
  };
  (channels.events.messages as Document).A = ref('/components/messages/C');
  components.messages.C = { payload: { type: 'boolean' } };
  return contract;
}

it('honors a separate component override for a newly occupied alias', async () => {
  const path = '/operations/exchange/messages';
  const component = '/components/messages/C';
  const { rows, details } = await compare(
    aliasSelection('send', false, ['A', 'B'], true),
    addedAliasSelection(),
    'send',
    [
      '/operations',
      '/operations/exchange',
      path,
      '/components/messages',
      component,
    ],
    { unclassified: 'warn' },
  );

  expect(details.artifact.decision).toBe('pass');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path,
        classificationSource: 'override',
        action: 'pass',
      }),
      expect.objectContaining({
        path: component,
        ruleId: 'operation-message-selection',
        classificationSource: 'override',
        nativeAction: 'add',
        action: 'pass',
      }),
    ]),
  );
}, 120_000);

it.each([
  { name: 'unchanged aliases', aliases: ['A', 'B'] },
  { name: 'swapped aliases', aliases: ['B', 'A'] },
] as const)(
  'rejects narrowing incoming replies with $name',
  async ({ aliases }) => {
    const path = '/operations/exchange/reply/messages';
    const { rows, details } = await compare(
      aliasSelection('receive', true, ['A', 'B'], false),
      aliasSelection('receive', true, aliases, true),
      'receive',
      [],
      { unclassified: 'warn', shadow: false },
    );

    expect(details.artifact.decision).toBe('fail');
    expect(rows[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          location: path,
          direction: 'receive',
          ruleId: 'operation-message-selection',
          semanticResult: 'incompatible',
          classification: 'breaking',
          action: 'fail',
        }),
      ]),
    );
  },
  120_000,
);

it('rejects a newly occupied alias when only the sender list is overridden', async () => {
  const path = '/operations/exchange/messages';
  const { rows, details } = await compare(
    aliasSelection('send', false, ['A', 'B'], true),
    addedAliasSelection(),
    'send',
    ['/operations', '/operations/exchange', path],
  );

  expect(details.artifact.decision).toBe('fail');
  expect(rows[0].findings.filter(({ action }) => action === 'fail')).toEqual([
    expect.objectContaining({
      direction: 'send',
      ruleId: 'operation-message-selection',
      semanticResult: 'incompatible',
      nativeEdits: expect.arrayContaining([
        expect.objectContaining({
          path: '/components/messages/C',
          nativeAction: 'add',
        }),
      ]),
    }),
  ]);
}, 120_000);

it('accepts a reordered receiver selection when the removed message is overridden', async () => {
  const parents = ['/components', '/components/messages'];
  const component = '/components/messages/B';
  const { rows, details } = await compare(
    patternSelection('receive', false, ['A', 'B', 'C'], ['A', 'B']),
    patternSelection('receive', false, ['A', 'C'], ['C', 'A']),
    'receive',
    [...parents, component],
    { unclassifiedOverridePaths: parents },
  );

  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: component,
        nativeAction: 'remove',
        classificationSource: 'override',
        action: 'pass',
      }),
    ]),
  );
  expect(rows[0].findings.filter(({ action }) => action !== 'pass')).toEqual(
    [],
  );
  expect(details.artifact.decision).toBe('pass');
  expect(rows[0].preview).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        location: '/operations/exchange/messages',
        direction: 'receive',
        active: expect.arrayContaining([
          expect.objectContaining({ path: component, action: 'pass' }),
        ]),
      }),
    ]),
  );
}, 120_000);

it('accepts an outgoing reply replacement across a channel alias rotation', async () => {
  const parents = ['/components', '/components/messages'];
  const component = '/components/messages/B';
  const { rows, details } = await compare(
    patternSelection('send', true, ['A', 'C'], ['A', 'C'], { A: 'B' }),
    patternSelection('send', true, ['A', 'B', 'C'], ['A', 'B']),
    'send',
    [...parents, component],
    { shadow: false, unclassifiedOverridePaths: parents },
  );

  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: component,
        direction: 'send',
        nativeAction: 'add',
        classificationSource: 'override',
        action: 'pass',
      }),
    ]),
  );
  expect(rows[0].findings.filter(({ action }) => action !== 'pass')).toEqual(
    [],
  );
  expect(details.artifact.decision).toBe('pass');
  expect(rows[0].preview).toEqual([]);
}, 120_000);

it('preserves the patterns of both retained messages when their positions swap', async () => {
  const parents = ['/components', '/components/messages'];
  const component = '/components/messages/B';
  const { rows, details } = await compare(
    patternSelection('receive', false, ['A', 'B', 'C', 'D'], ['A', 'D', 'B']),
    patternSelection('receive', false, ['A', 'C', 'D'], ['D', 'A', 'C']),
    'receive',
    [...parents, component],
    { unclassifiedOverridePaths: parents },
  );

  expect(rows[0].findings.filter(({ action }) => action !== 'pass')).toEqual(
    [],
  );
  expect(details.artifact.decision).toBe('pass');
  expect(rows[0].preview).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        location: '/operations/exchange/messages',
        direction: 'receive',
        native: expect.arrayContaining([
          expect.objectContaining({
            path: '/operations/exchange/messages/0/payload/pattern',
          }),
          expect.objectContaining({
            path: '/operations/exchange/messages/1/payload/pattern',
          }),
        ]),
      }),
    ]),
  );
}, 120_000);

it('still rejects a real payload change for a retained receiver message', async () => {
  const parents = ['/components', '/components/messages'];
  const component = '/components/messages/B';
  const before = patternSelection(
    'receive',
    false,
    ['A', 'B', 'C'],
    ['A', 'B'],
  );
  const after = patternSelection('receive', false, ['A', 'C'], ['C', 'A']);
  const oldMessages = (before.components as { messages: Document }).messages;
  const newMessages = (after.components as { messages: Document }).messages;
  oldMessages.A = { payload: { type: 'string', const: 'a' } };
  newMessages.A = { payload: { type: 'boolean' } };

  const { rows, details } = await compare(
    before,
    after,
    'receive',
    [...parents, component],
    { unclassifiedOverridePaths: parents },
  );

  expect(details.artifact.decision).toBe('fail');
  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: component,
        classificationSource: 'override',
        action: 'pass',
      }),
      expect.objectContaining({
        direction: 'receive',
        messageName: 'A',
        schemaPath: '/type',
        ruleId: 'payload-type-changed',
        semanticResult: 'incompatible',
        action: 'fail',
      }),
    ]),
  );
}, 120_000);

it('keeps the native sender length conflict when the last message moves', async () => {
  const contract = (selected: readonly string[]) => {
    const document = taggedSelection('send', false, false, ['A', 'B', 'C']);
    const { exchange } = document.operations as Record<string, Document>;
    exchange.messages = selected.map((name) =>
      ref('/channels/events/messages/' + name),
    );
    return document;
  };
  const path = '/operations/exchange/messages/2';
  const { rows, details } = await compare(
    contract(['C', 'B', 'A']),
    contract(['A', 'B']),
    'send',
    [],
  );

  expect(rows[0].findings.filter(({ action }) => action === 'fail')).toEqual([
    expect.objectContaining({
      path,
      ruleId: 'operation-message-selection',
      semanticResult: 'compatible',
      classification: 'unclassified',
      nativeAction: 'remove',
      nativeClassification: 'breaking',
      action: 'fail',
    }),
  ]);
  expect(details.artifact.decision).toBe('fail');
}, 120_000);
