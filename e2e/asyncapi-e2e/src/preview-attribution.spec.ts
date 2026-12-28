import { execa } from 'execa';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const packageRoot = new URL('../../../packages/asyncapi/', import.meta.url);
const workspaceHelper = new URL(
  '../../../tools/asyncapi-benchmark/workspace.mjs',
  import.meta.url,
);

function contract(tags: Record<string, string>) {
  return {
    asyncapi: '3.0.0',
    info: { title: 'Preview attribution', version: '1.0.0' },
    channels: {
      events: {
        address: 'events',
        messages: Object.fromEntries(
          Object.keys(tags).map((name) => [
            name,
            { $ref: '#/components/messages/' + name },
          ]),
        ),
      },
    },
    operations: {
      publish: { action: 'send', channel: { $ref: '#/channels/events' } },
    },
    components: {
      messages: Object.fromEntries(
        Object.entries(tags).map(([name, tag]) => [
          name,
          {
            payload: {
              type: 'object',
              properties: { event: { type: 'string', const: tag } },
              required: ['event'],
            },
          },
        ]),
      ),
    },
  };
}

async function execaResult(
  workspace: { nx(args: string[]): Promise<{ stdout: string }> },
  args: string[],
) {
  try {
    return { ...(await workspace.nx(args)), exitCode: 0 };
  } catch (error) {
    // The installed workspace helper uses Node's execFile for Nx.
    const code = (error as { code?: string | number }).code;
    if (typeof code !== 'number') throw error;
    return { exitCode: code };
  }
}

it('reports the scoped override only on the independently breaking selection change', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'asyncapi-preview-e2e-'));
  try {
    const archive = join(temporary, 'asyncapi.tgz');
    await execa('pnpm', ['pack', '--out', archive], { cwd: packageRoot });
    const { withInstalledWorkspace } = await import(workspaceHelper.href);
    await withInstalledWorkspace(
      {
        reference: archive,
        nxVersion: process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0',
      },
      async (workspace: {
        root: string;
        nx(args: string[]): Promise<{ stdout: string }>;
      }) => {
        const save = (path: string, value: unknown) =>
          writeFile(join(workspace.root, path), JSON.stringify(value));
        await workspace.nx([
          'generate',
          '@hao-nx-toolkit/asyncapi:contract',
          '--name=events',
          '--format=json',
          '--no-interactive',
        ]);
        await save('baseline.json', contract({ A: 'A' }));
        await save(
          'contracts/asyncapi/events/asyncapi.json',
          contract({
            B: 'A',
            C: 'C',
          }),
        );
        const overridePath = '/components/messages/C';
        const rule = {
          add: 'non-breaking',
          remove: 'non-breaking',
          edit: 'non-breaking',
        };
        await save('overrides.json', {
          '/components/messages': rule,
          [overridePath]: rule,
        });
        const command = [
          'run',
          'events:breaking',
          '--baselineFile=baseline.json',
          '--policy.unclassified=warn',
          '--reportFile=reports/{projectName}.json',
          '--skipNxCache',
          '--output-style=static',
        ];
        const report = async () =>
          JSON.parse(
            await readFile(
              join(workspace.root, 'reports/asyncapi-events.json'),
              'utf8',
            ),
          );
        const withOverride = [...command, '--overrideFile=overrides.json'];
        await workspace.nx([...withOverride, '--format=json']);
        const normal = await report();
        expect(normal).toMatchObject({ decision: 'warn', success: true });
        const { stdout } = await workspace.nx([
          ...withOverride,
          '--format=text',
          '--shadow=true',
        ]);
        const { shadow, ...activeReport } = await report();
        expect(activeReport).toEqual(normal);

        const rows = shadow.filter(
          (row: { ruleId: string }) =>
            row.ruleId === 'operation-message-selection',
        );
        expect(rows).toEqual([
          expect.objectContaining({
            operation: 'publish',
            direction: 'send',
            location: '/operations/publish/messages',
            proposed: { classification: 'breaking', action: 'fail' },
            native: expect.arrayContaining([
              expect.objectContaining({ path: overridePath, applicable: true }),
            ]),
            active: [
              {
                classification: 'non-breaking',
                classificationSource: 'override',
                action: 'pass',
                path: overridePath,
              },
            ],
          }),
          expect.objectContaining({
            operation: 'publish',
            direction: 'send',
            location: '/operations/publish/messages',
            proposed: { classification: 'unclassified', action: 'warn' },
            native: expect.arrayContaining([
              expect.objectContaining({ path: '/components/messages/B' }),
            ]),
            active: [
              expect.objectContaining({
                classification: 'unclassified',
                action: 'warn',
              }),
            ],
          }),
        ]);
        const textRows = stdout
          .split('\n')
          .filter(
            (line) =>
              line.includes('[shadow]') &&
              line.includes('(operation-message-selection,'),
          );
        expect(textRows).toHaveLength(2);
        expect(textRows[0]).toContain(
          'active non-breaking/pass (override) at /components/messages/C; proposed breaking/fail',
        );
        expect(textRows[1]).toMatch(
          /active unclassified\/warn at \S+; proposed unclassified\/warn/,
        );

        const noOverride = await execaResult(workspace, [
          ...command,
          '--format=json',
          '--shadow=true',
        ]);
        expect(noOverride.exitCode).toBe(1);
        const unoverridden = await report();
        expect(unoverridden).toMatchObject({
          decision: 'fail',
          success: false,
          shadow: [
            {
              location: '/operations/publish/messages',
              proposed: { classification: 'breaking', action: 'fail' },
              active: [{ classification: 'breaking', action: 'fail' }],
            },
            {
              location: '/operations/publish/messages',
              proposed: { classification: 'unclassified', action: 'warn' },
              active: [{ classification: 'unclassified', action: 'warn' }],
            },
          ],
        });

        const nativeOnly = [...withOverride, '--payloadAnalyzer=none'];
        const nativeResult = await execaResult(workspace, nativeOnly);
        const nativeReport = await report();
        const nativePreviewResult = await execaResult(workspace, [
          ...nativeOnly,
          '--shadow=true',
        ]);
        expect(nativePreviewResult.exitCode).toBe(nativeResult.exitCode);
        const { shadow: nativeShadow, ...nativeActiveReport } = await report();
        expect(nativeActiveReport).toEqual(nativeReport);
        expect(nativeShadow).toMatchObject([
          {
            active: expect.arrayContaining([
              expect.objectContaining({
                classification: 'non-breaking',
                classificationSource: 'override',
                path: overridePath,
              }),
            ]),
          },
          {
            active: expect.arrayContaining([
              expect.objectContaining({
                classificationSource: 'native',
                path: '/components/messages/B',
              }),
            ]),
          },
        ]);
        expect(nativeShadow[1].active).not.toEqual(
          expect.arrayContaining([
            expect.objectContaining({ path: overridePath }),
          ]),
        );
      },
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}, 120_000);
