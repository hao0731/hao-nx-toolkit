import { execa } from 'execa';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const packageRoot = new URL('../../../packages/asyncapi/', import.meta.url);
const workspaceHelper = new URL(
  '../../../tools/asyncapi-benchmark/workspace.mjs',
  import.meta.url,
);

type Schema = Record<string, unknown>;
type Mode = 'git' | 'artifact' | 'rename';
type Comparison = {
  rows: { mode: Mode; findings: Record<string, unknown>[] }[];
  details: Partial<Record<Mode, { decision: string }>>;
};

function contract(payload: Schema) {
  return {
    asyncapi: '3.0.0',
    info: { title: 'Receiver constraints', version: '1.0.0' },
    channels: {
      events: { address: 'events', messages: { event: { payload } } },
    },
    operations: {
      consume: { action: 'receive', channel: { $ref: '#/channels/events' } },
    },
  };
}

function compareReceiver(
  before: Schema,
  after: Schema,
  { override, modes }: { override?: string; modes?: Mode[] } = {},
) {
  return compareContracts(contract(before), contract(after), {
    ...(override && {
      override: '/channels/events/messages/event/payload/' + override,
    }),
    modes,
  });
}

async function compareContracts(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  {
    override,
    modes = ['artifact'],
    operation = 'consume',
    direction = 'receive',
  }: {
    override?: string;
    modes?: Mode[];
    operation?: string;
    direction?: 'send' | 'receive';
  } = {},
): Promise<Comparison> {
  const temporary = await mkdtemp(join(tmpdir(), 'asyncapi-constraints-'));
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
      async (workspace: {
        root: string;
        nx(args: string[]): Promise<unknown>;
      }) => {
        if (override) {
          // The native diff traverses the override's configured path prefixes.
          const parts = override.split('/');
          const rule = {
            add: 'non-breaking',
            remove: 'non-breaking',
            edit: 'non-breaking',
          };
          await writeFile(
            join(workspace.root, 'payload-rules.json'),
            JSON.stringify(
              Object.fromEntries(
                parts
                  .slice(2)
                  .map((_, index) => [
                    parts.slice(0, index + 3).join('/'),
                    rule,
                  ]),
              ),
            ),
          );
        }
        return comparePair(
          {
            ...workspace,
            nx: (args: string[]) =>
              workspace.nx(
                args
                  .map((argument) =>
                    argument === '--policy.unclassified=error'
                      ? '--policy.unclassified=warn'
                      : argument,
                  )
                  .concat(
                    override && args.includes('compatibility-events:breaking')
                      ? ['--overrideFile=payload-rules.json']
                      : [],
                  ),
              ),
          },
          {
            before,
            after,
            rows: [
              {
                id: operation,
                operation,
                direction,
                channel: 'events',
              },
            ],
          },
          modes,
        );
      },
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

it('reports a newly declared property break alongside an unresolved sibling', async () => {
  const before = { type: 'object', additionalProperties: { type: 'integer' } };
  const modes = ['git', 'artifact', 'rename'] as const;
  const { rows, details } = await compareReceiver(
    before,
    {
      ...before,
      properties: {
        note: { type: 'string' },
        r: { type: 'string', pattern: '^abc$' },
      },
    },
    { modes: [...modes] },
  );

  expect(rows.map(({ mode }) => mode)).toEqual(modes);
  for (const { mode, findings } of rows) {
    expect(
      findings.filter(
        ({ schemaPath }) =>
          typeof schemaPath === 'string' &&
          schemaPath.startsWith('/properties'),
      ),
    ).toEqual([
      expect.objectContaining({
        operation: 'consume',
        direction: 'receive',
        schemaPath: '/properties/note',
        semanticResult: 'incompatible',
        classification: 'breaking',
        action: 'fail',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({
            path: '/channels/events/messages/event/payload/properties',
            nativeAction: 'add',
          }),
        ]),
      }),
      expect.objectContaining({
        operation: 'consume',
        direction: 'receive',
        schemaPath: '/properties/r',
        semanticResult: 'unknown',
        classification: 'unclassified',
        action: 'warn',
      }),
    ]);
    expect(details[mode]?.decision).toBe('fail');
  }
}, 120_000);

it('passes when an override covers the receiver’s only tightened integer bound', async () => {
  const { rows, details } = await compareReceiver(
    { type: 'integer', minimum: 0, maximum: 10 },
    { type: 'integer', minimum: -2, maximum: 8 },
    { override: 'maximum' },
  );

  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'consume',
        schemaPath: '/minimum',
        semanticResult: 'compatible',
        classification: 'non-breaking',
        action: 'pass',
      }),
      expect.objectContaining({
        operation: 'consume',
        schemaPath: '/maximum',
        semanticResult: 'incompatible',
        classification: 'non-breaking',
        classificationSource: 'override',
        action: 'pass',
      }),
    ]),
  );
  expect(details.artifact?.decision).toBe('pass');
}, 120_000);

it('attributes a receiver’s array size break to the tightened maximum', async () => {
  const schema = { type: 'array', items: { type: 'integer' } };
  const { rows, details } = await compareReceiver(
    { ...schema, minItems: 2, maxItems: 5 },
    { ...schema, minItems: 1, maxItems: 4 },
  );

  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'consume',
        schemaPath: '/minItems',
        semanticResult: 'compatible',
        classification: 'non-breaking',
        action: 'pass',
      }),
      expect.objectContaining({
        operation: 'consume',
        schemaPath: '/maxItems',
        semanticResult: 'incompatible',
        classification: 'breaking',
        action: 'fail',
        changedConstraint: { before: 5, after: 4 },
      }),
    ]),
  );
  expect(details.artifact?.decision).toBe('fail');
}, 120_000);

it('reports an integer counterexample at the rejecting maximum', async () => {
  const { rows, details } = await compareReceiver(
    { type: 'integer', minimum: 0, maximum: 10 },
    { type: 'integer', minimum: -2, maximum: 8 },
  );

  expect(rows[0].findings).toMatchObject([
    {
      schemaPath: '/minimum',
      classification: 'non-breaking',
      action: 'pass',
    },
    {
      operation: 'consume',
      direction: 'receive',
      schemaPath: '/maximum',
      classification: 'breaking',
      action: 'fail',
      changedConstraint: { before: 10, after: 8 },
    },
  ]);
  expect(rows[0].findings[0]).not.toHaveProperty('counterexample');
  expect([9, 10]).toContain(rows[0].findings[1].counterexample);
  expect(details.artifact?.decision).toBe('fail');
}, 120_000);

it('fails on the uncovered receiver enum value after a positional override', async () => {
  const { rows, details } = await compareReceiver(
    { type: 'integer', enum: [1, 2, 3] },
    { type: 'integer', enum: [4, 5, 3] },
    { override: 'enum/0' },
  );

  expect(rows[0].findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        schemaPath: '/enum/0',
        classificationSource: 'override',
        classification: 'non-breaking',
        action: 'pass',
      }),
      expect.objectContaining({
        schemaPath: '/enum',
        operation: 'consume',
        direction: 'receive',
        semanticResult: 'incompatible',
        classification: 'breaking',
        action: 'fail',
        counterexample: 2,
      }),
    ]),
  );
  expect(
    rows[0].findings.filter(({ action }) => action === 'fail'),
  ).toHaveLength(1);
  expect(details.artifact?.decision).toBe('fail');
}, 120_000);

function taggedEvent(tag: string) {
  return {
    type: 'object',
    required: ['kind'],
    properties: { kind: { type: 'string', const: tag } },
  };
}

function taggedSelection(tags: string[], explicit = false) {
  return {
    asyncapi: '3.0.0',
    info: { title: 'Publisher variants', version: '1.0.0' },
    channels: {
      events: {
        address: 'events',
        messages: Object.fromEntries(
          tags.map((tag) => [tag, { $ref: '#/components/messages/' + tag }]),
        ),
      },
    },
    operations: {
      publish: {
        action: 'send',
        channel: { $ref: '#/channels/events' },
        ...(explicit && {
          messages: tags.map((tag) => ({
            $ref: '#/channels/events/messages/' + tag,
          })),
        }),
      },
    },
    components: {
      messages: Object.fromEntries(
        tags.map((tag) => [tag, { payload: taggedEvent(tag) }]),
      ),
    },
  };
}

it.each([
  { explicit: false, selection: 'implicit' },
  { explicit: true, selection: 'explicit' },
])(
  'fails on an uncovered message added to an $selection sender selection',
  async ({ explicit }) => {
    const { rows, details } = await compareContracts(
      taggedSelection(['A'], explicit),
      taggedSelection(['A', 'B', 'C'], explicit),
      {
        operation: 'publish',
        direction: 'send',
        override: '/components/messages/B',
      },
    );

    const selection = rows[0].findings.filter(
      ({ ruleId }) => ruleId === 'operation-message-selection',
    );
    expect(selection).toEqual([
      expect.objectContaining({
        path: '/components/messages/B',
        operation: 'publish',
        classificationSource: 'override',
        classification: 'non-breaking',
        action: 'pass',
      }),
      expect.objectContaining({
        operation: 'publish',
        direction: 'send',
        semanticResult: 'incompatible',
        classification: 'breaking',
        action: 'fail',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({ path: '/components/messages/C' }),
        ]),
      }),
    ]);
    expect(
      rows[0].findings.filter(({ action }) => action === 'fail'),
    ).toHaveLength(1);
    expect(details.artifact?.decision).toBe('fail');
  },
  120_000,
);

function taggedComposition(tags: string[], keyword: 'oneOf' | 'anyOf') {
  const document = contract({
    [keyword]: tags.map((tag) => ({ $ref: '#/components/schemas/' + tag })),
  });
  return {
    ...document,
    operations: {
      publish: { action: 'send', channel: { $ref: '#/channels/events' } },
    },
    components: {
      schemas: Object.fromEntries(tags.map((tag) => [tag, taggedEvent(tag)])),
    },
  };
}

it.each(['oneOf', 'anyOf'] as const)(
  'fails on an uncovered %s branch after overriding a different component',
  async (keyword) => {
    const { rows, details } = await compareContracts(
      taggedComposition(['A', 'B'], keyword),
      taggedComposition(['A', 'B', 'C', 'D'], keyword),
      {
        operation: 'publish',
        direction: 'send',
        override: '/components/schemas/C',
      },
    );

    const composition = rows[0].findings.filter(
      ({ ruleId }) => ruleId === 'payload-composition-changed',
    );
    expect(composition).toEqual([
      expect.objectContaining({
        path: '/components/schemas/C',
        schemaPath: '/' + keyword + '/2',
        operation: 'publish',
        classificationSource: 'override',
        classification: 'non-breaking',
        action: 'pass',
      }),
      expect.objectContaining({
        schemaPath: '/' + keyword,
        operation: 'publish',
        direction: 'send',
        semanticResult: 'incompatible',
        classification: 'breaking',
        action: 'fail',
        nativeEdits: expect.arrayContaining([
          expect.objectContaining({ path: '/components/schemas/D' }),
        ]),
      }),
    ]);
    expect(composition[1]).not.toHaveProperty('counterexample');
    expect(
      rows[0].findings.filter(({ action }) => action === 'fail'),
    ).toHaveLength(1);
    expect(details.artifact?.decision).toBe('fail');
  },
  120_000,
);

it('passes when an overridden enum value is the only loss and retained values move', async () => {
  const { rows, details } = await compareReceiver(
    { type: 'integer', enum: [1, 2, 3] },
    { type: 'integer', enum: [4, 3, 2] },
    { override: 'enum/0' },
  );

  expect(rows[0].findings).toEqual([
    expect.objectContaining({
      schemaPath: '/enum/0',
      classificationSource: 'override',
      classification: 'non-breaking',
      action: 'pass',
    }),
    expect.objectContaining({
      schemaPath: '/enum',
      semanticResult: 'compatible',
      classification: 'non-breaking',
      action: 'pass',
    }),
  ]);
  expect(rows[0].findings[1]).not.toHaveProperty('counterexample');
  expect(details.artifact?.decision).toBe('pass');
}, 120_000);

it('warns when an uncovered selected variant overlaps an existing variant', async () => {
  const after = taggedSelection(['A', 'B', 'C']);
  after.components.messages.C.payload = taggedEvent('A');
  const { rows, details } = await compareContracts(
    taggedSelection(['A']),
    after,
    {
      operation: 'publish',
      direction: 'send',
      override: '/components/messages/B',
    },
  );

  const selection = rows[0].findings.filter(
    ({ ruleId }) => ruleId === 'operation-message-selection',
  );
  expect(selection).toEqual([
    expect.objectContaining({
      path: '/components/messages/B',
      classificationSource: 'override',
      classification: 'non-breaking',
      action: 'pass',
    }),
    expect.objectContaining({
      operation: 'publish',
      semanticResult: 'unknown',
      classification: 'unclassified',
      action: 'warn',
      nativeEdits: expect.arrayContaining([
        expect.objectContaining({ path: '/components/messages/C' }),
      ]),
    }),
  ]);
  expect(selection[1]).not.toHaveProperty('counterexample');
  expect(details.artifact?.decision).toBe('warn');
}, 120_000);

it('fails on the uncovered receiver type after a positional override', async () => {
  const { rows, details } = await compareReceiver(
    { type: ['string', 'integer', 'boolean'] },
    { type: ['object', 'null', 'boolean'] },
    { override: 'type/0' },
  );

  expect(rows[0].findings).toEqual([
    expect.objectContaining({
      schemaPath: '/type/0',
      classificationSource: 'override',
      classification: 'non-breaking',
      action: 'pass',
    }),
    expect.objectContaining({
      schemaPath: '/type',
      semanticResult: 'incompatible',
      classification: 'breaking',
      action: 'fail',
    }),
  ]);
  expect(Number.isInteger(rows[0].findings[1].counterexample)).toBe(true);
  expect(details.artifact?.decision).toBe('fail');
}, 120_000);

it('fails on an uncovered required property after a positional override', async () => {
  const text = { type: 'string' };
  const schema = { type: 'object', properties: { a: text, b: text, c: text } };
  const { rows, details } = await compareReceiver(
    { ...schema, required: ['a'] },
    { ...schema, required: ['a', 'b', 'c'] },
    { override: 'required/1' },
  );

  expect(rows[0].findings).toEqual([
    expect.objectContaining({
      schemaPath: '/required/1',
      classificationSource: 'override',
      classification: 'non-breaking',
      action: 'pass',
    }),
    expect.objectContaining({
      schemaPath: '/required',
      semanticResult: 'incompatible',
      classification: 'breaking',
      action: 'fail',
      counterexample: expect.objectContaining({ a: expect.any(String) }),
    }),
  ]);
  expect(rows[0].findings[1].counterexample).not.toHaveProperty('c');
  expect(details.artifact?.decision).toBe('fail');
}, 120_000);
