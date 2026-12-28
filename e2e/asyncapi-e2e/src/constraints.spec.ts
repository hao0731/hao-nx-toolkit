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

async function compareReceiver(
  before: Schema,
  after: Schema,
  {
    override,
    modes = ['artifact'],
  }: { override?: 'maximum'; modes?: Mode[] } = {},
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
          const path = '/channels/events/messages/event/payload/' + override;
          // The native diff traverses the override's configured path prefixes.
          const parts = path.split('/');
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
            before: contract(before),
            after: contract(after),
            rows: [
              {
                id: 'consume',
                operation: 'consume',
                direction: 'receive',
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
