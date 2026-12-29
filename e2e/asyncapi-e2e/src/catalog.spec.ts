import { execa } from 'execa';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const packageRoot = new URL('../../../packages/asyncapi/', import.meta.url);
const workspaceHelper = new URL(
  '../../../tools/asyncapi-benchmark/workspace.mjs',
  import.meta.url,
);
const archives = new URL('./compatibility/v0.7.0/', import.meta.url);

const readJson = async (path: string | URL) =>
  JSON.parse(await readFile(path, 'utf8'));
type NativeEvidence = {
  path: string;
  after: unknown;
  nativeClassification: string;
  nativeAction: string;
};
type CommandResult = { stdout: string; code?: number };
type InstalledWorkspace = {
  root: string;
  run: (command: string, args: string[]) => Promise<CommandResult>;
  nx: (args: string[]) => Promise<CommandResult>;
};
type Registration =
  | string
  | {
      plugin: string;
      options?: Record<string, unknown>;
    };
type Case = 'git' | 'artifact' | 'rename' | 'review' | 'new';

function reportContract(
  scenario: Case,
  archived: Awaited<ReturnType<typeof readJson>>,
  baseline: string,
) {
  const expected = structuredClone(archived);
  expected.baseline.identifier = baseline;
  if (expected.policyOrigin) expected.policyOrigin.revision = baseline;
  for (const project of expected.projectPolicies ?? []) {
    project.policyOrigin.revision = baseline;
  }
  for (const finding of expected.findings) {
    // Explanatory text may evolve while the structured fields retain meaning.
    finding.message = expect.any(String);
    if (finding.policyOrigin) finding.policyOrigin.revision = baseline;
  }
  if (scenario === 'review') {
    const nativeEdits = expected.findings.map(
      ({
        path,
        after,
        nativeClassification,
        nativeAction,
      }: NativeEvidence) => ({
        path,
        after,
        nativeClassification,
        nativeAction,
      }),
    );
    const canonical = expected.findings.find(({ path }: NativeEvidence) =>
      path.startsWith('/channels/'),
    );
    // The formerly separate aliases now share one semantic review finding.
    expect(canonical).toBeDefined();
    expected.findings = [
      {
        ...canonical,
        classificationSource: 'payload-analyzer',
        ruleId: 'payload-keyword-unsupported',
        semanticResult: 'unknown',
        nativeEdits: expect.arrayContaining(nativeEdits),
      },
    ];
  }
  return expected;
}

it('replays archived reports and compares a recursive saved bundle through the installed CLI', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'asyncapi-report-contract-'));
  try {
    const archive = join(temporary, 'asyncapi.tgz');
    await execa('pnpm', ['pack', '--out', archive], { cwd: packageRoot });
    const { withInstalledWorkspace, plugin, defaultNx } = await import(
      workspaceHelper.href
    );
    await withInstalledWorkspace(
      {
        reference: archive,
        nxVersion: process.env.TOOLKIT_E2E_NX_VERSION ?? defaultNx,
      },
      async ({ root, run, nx }: InstalledWorkspace) => {
        const project = 'orders';
        const directory = 'contracts/asyncapi/' + project;
        const entry = directory + '/asyncapi.json';
        const manifest = directory + '/project.json';
        const save = (path: string, value: unknown) =>
          writeFile(join(root, path), JSON.stringify(value));
        const git = async (...args: string[]) =>
          (await run('git', args)).stdout.trim();
        const commit = async (...paths: string[]) => {
          await git('add', ...paths);
          await git(
            '-c',
            'user.name=Test',
            '-c',
            'user.email=test@example.invalid',
            '-c',
            'commit.gpgSign=false',
            'commit',
            '-qm',
            'Test baseline',
          );
          return git('rev-parse', 'HEAD');
        };
        const compare = async (
          label: string,
          target: string,
          args: string[],
        ) => {
          const reportPath = 'reports/' + label;
          const result = await nx([
            'run',
            target,
            '--format=json',
            '--output-style=static',
            '--skipNxCache',
            '--reportFile=' + reportPath + '/{protocol}/{projectName}.json',
            ...args,
          ]).catch((error: { code?: unknown }) => {
            if (typeof error.code !== 'number') throw error;
            return error;
          });
          const targetProject = target.split(':')[0];
          const report = await readJson(
            join(root, reportPath, 'asyncapi', targetProject + '.json'),
          );
          return { report, exitCode: result.code ?? 0 };
        };
        const check = async (
          scenario: Case,
          baseline: string,
          ...args: string[]
        ) => {
          const target =
            scenario === 'rename'
              ? 'asyncapi-governance:check-deletions'
              : project + ':breaking';
          const { report, exitCode } = await compare(scenario, target, args);
          const archived = await readJson(
            new URL(scenario + '.json', archives),
          );
          const contract = reportContract(scenario, archived, baseline);
          expect(exitCode, scenario).toBe(archived.success ? 0 : 1);
          expect(report, scenario).toMatchObject(contract);
          return { report, contract };
        };

        await git('init', '-q');
        const missing = await commit(
          'nx.json',
          'asyncapi-governance/project.json',
        );
        await nx([
          'generate',
          plugin + ':contract',
          '--name=' + project,
          '--format=json',
          '--no-interactive',
        ]);
        const document = {
          asyncapi: '3.0.0',
          info: { title: 'Orders', version: '1.0.0' },
          channels: {
            events: {
              address: 'orders',
              messages: {
                updated: {
                  name: 'Updated',
                  payload: {
                    type: 'object',
                    properties: {
                      id: {
                        type: 'string',
                        pattern: undefined as string | undefined,
                      },
                    },
                  },
                },
              },
            },
          },
          operations: {
            publish: { action: 'send', channel: { $ref: '#/channels/events' } },
          },
        };
        await save(entry, document);
        await check(
          'new',
          missing,
          '--against=' + missing,
          '--policy.source=baseline',
          '--onMissingBaseline=skip-new',
        );

        const base = await commit(directory, 'nx.json');
        await save('archive.json', document);
        const properties =
          document.channels.events.messages.updated.payload.properties;
        properties.id.type = 'integer';
        await save(entry, document);
        await check('git', base, '--against=' + base);
        const { report, contract } = await check(
          'artifact',
          'archive.json',
          '--baselineFile=archive.json',
          '--policy.mode=warn',
        );
        const removedEvidence = structuredClone(report);
        delete removedEvidence.findings[0].nativeEdits;
        expect(() => expect(removedEvidence).toMatchObject(contract)).toThrow();
        const changedDecision = { ...report, decision: 'pass' };
        expect(() => expect(changedDecision).toMatchObject(contract)).toThrow();

        properties.id.type = 'string';
        properties.id.pattern = '^A';
        await save(entry, document);
        await check('review', base, '--against=' + base);

        properties.id.type = 'integer';
        properties.id.pattern = undefined;
        await save(entry, document);
        await save(manifest, {
          ...(await readJson(join(root, manifest))),
          name: 'renamed-orders',
        });
        const config = await readJson(join(root, 'nx.json'));
        config.plugins = config.plugins.map((value: Registration) =>
          (typeof value === 'string' ? value : value.plugin) === plugin
            ? {
                plugin,
                options: {
                  ...(typeof value === 'string' ? {} : value.options),
                  breaking: {
                    policy: { mode: 'warn' },
                    renames: { orders: 'renamed-orders' },
                  },
                },
              }
            : value,
        );
        await save('nx.json', config);
        await check(
          'rename',
          base,
          '--against=' + base,
          '--policy.source=baseline',
        );

        // A validated self-contained artifact can retain a local recursive
        // pointer. Keep the current source acyclic so it can be bundled.
        const tree = (items: object, independentType: string) => ({
          ...document,
          channels: {
            events: {
              address: 'orders',
              messages: {
                updated: {
                  name: 'Updated',
                  payload: { $ref: '#/components/schemas/Tree' },
                },
                independent: {
                  name: 'Other',
                  payload: { type: independentType },
                },
              },
            },
          },
          components: {
            schemas: {
              Tree: {
                type: 'object',
                properties: { children: { type: 'array', items } },
              },
            },
          },
        });
        await save(
          'tree.json',
          tree({ $ref: '#/components/schemas/Tree' }, 'integer'),
        );
        await save(entry, tree({ type: 'object' }, 'string'));
        const recursive = await compare(
          'recursive',
          'renamed-orders:breaking',
          [
            '--baselineFile=tree.json',
            '--policy.mode=enforce',
            '--policy.unclassified=warn',
          ],
        );
        expect(recursive.exitCode).toBe(1);
        expect(recursive.report).toMatchObject({
          baseline: { kind: 'artifact', identifier: 'tree.json' },
          status: 'breaking',
          decision: 'fail',
          success: false,
          findings: expect.arrayContaining([
            expect.objectContaining({
              operation: 'publish',
              messageName: 'updated',
              classification: 'unclassified',
              action: 'warn',
              ruleId: 'payload-schema-recursive',
              schemaPath: '/properties/children/items',
              message: expect.stringMatching(/recursive reference/i),
            }),
            expect.objectContaining({
              operation: 'publish',
              messageName: 'independent',
              classification: 'breaking',
              action: 'fail',
              ruleId: 'payload-type-changed',
              schemaPath: '/type',
            }),
          ]),
        });
      },
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}, 120_000);
