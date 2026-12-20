import {
  createProjectGraphAsync,
  logger,
  writeJson,
  type ProjectGraph,
} from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { resolveCorePeer } from '../../config/core-peer';
import { resolveOapiCodegen } from '../../tools/oapi-codegen';
import doctor from './doctor';

vi.mock('@nx/devkit', async (load) => ({
  ...(await load<typeof import('@nx/devkit')>()),
  createProjectGraphAsync: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn() },
}));
vi.mock('../../config/core-peer', () => ({ resolveCorePeer: vi.fn() }));
vi.mock('../../tools/oapi-codegen', async (load) => ({
  ...(await load<typeof import('../../tools/oapi-codegen')>()),
  resolveOapiCodegen: vi.fn(),
}));
vi.mock('node:child_process', async (load) => ({
  ...(await load<typeof import('node:child_process')>()),
  execFileSync: (_name: string, args: string[]) =>
    args[0] === 'version' ? 'go version go1.26.2' : '/consumer/go.mod',
}));

beforeEach(() => vi.resetAllMocks());

it('prints missing-Core repair instructions inside the Go diagnostic without changing the workspace', async () => {
  const tree = createTreeWithEmptyWorkspace();
  vi.mocked(resolveCorePeer).mockImplementation(() => {
    throw new Error('Run pnpm nx add @hao-nx-toolkit/openapi.');
  });
  vi.mocked(resolveOapiCodegen).mockImplementation(() => {
    throw new Error('Cannot find executable oapi-codegen on PATH.');
  });
  const before = tree.listChanges();
  await doctor(tree);
  const warnings = vi.mocked(logger.warn).mock.calls.flat().join('\n');
  expect(warnings).toMatch(
    /Core dependency.*pnpm nx add @hao-nx-toolkit\/openapi/,
  );
  expect(warnings).toMatch(/tool missing.*go install.*@v2\.9\.0/);
  expect(tree.listChanges()).toEqual(before);
});

it('reports a custom codegen and drift target and diagnoses a consumer with a missing output input', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'openapi-go-doctor-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const tree = Object.assign(createTreeWithEmptyWorkspace(), { root });
  writeJson(tree, 'nx.json', {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/openapi',
        options: { bundleTargetName: 'assemble' },
      },
      {
        plugin: '@hao-nx-toolkit/openapi-go',
        options: {
          codegenTargetName: 'generate-go',
          checkGeneratedTargetName: 'verify-go',
        },
      },
    ],
  });
  mkdirSync(join(root, 'generated'), { recursive: true });
  writeFileSync(
    join(root, 'generated', 'openapi-go.json'),
    JSON.stringify({
      contract: 'shipping',
      config: 'tool.yml',
      outputDirectory: 'out',
      generatedMode: 'committed',
    }),
  );
  writeFileSync(
    join(root, 'generated', 'tool.yml'),
    'package: client\ngenerate: { client: true }\noutput: out/client.go\n',
  );
  const graph: ProjectGraph = {
    nodes: {
      shipping: {
        name: 'shipping',
        type: 'lib',
        data: {
          root: 'shipping',
          metadata: { openapi: { entry: 'swagger.yaml' } },
          targets: {
            assemble: {
              executor: '@hao-nx-toolkit/openapi:bundle',
              outputs: ['{workspaceRoot}/contracts/shipping/openapi.yaml'],
            },
          },
        },
      },
      client: {
        name: 'client',
        type: 'lib',
        data: {
          root: 'generated',
          targets: {
            'generate-go': {
              executor: '@hao-nx-toolkit/openapi-go:codegen',
              options: { binary: 'tools/oapi-codegen' },
            },
          },
        },
      },
      app: {
        name: 'app',
        type: 'app',
        data: {
          root: 'app',
          metadata: {
            openapiGoConnections: [
              {
                generated: 'client',
                target: 'compile',
                codegen: 'codegen',
                output: 'generated/out/old.go',
                ownsDependency: true,
                ownsInput: true,
              },
            ],
          },
          targets: {
            build: {
              dependsOn: [{ target: 'generate-go', projects: ['client'] }],
            },
            compile: {
              dependsOn: [
                { target: 'codegen', projects: ['client'], params: 'ignore' },
              ],
              inputs: [{ dependentTasksOutputFiles: 'generated/out/old.go' }],
            },
          },
        },
      },
    },
    dependencies: {
      app: [{ source: 'app', target: 'client', type: 'implicit' }],
    },
  };
  vi.mocked(createProjectGraphAsync).mockResolvedValue(graph);
  vi.mocked(resolveCorePeer).mockReturnValue('0.3.1');
  vi.mocked(resolveOapiCodegen).mockReturnValue({
    command: 'tools/oapi-codegen',
    args: [],
    source: 'binary',
    cwd: root,
    version: '2.9.0',
    identity: 'fixture',
    env: {},
  });
  await doctor(tree);
  const lines = vi.mocked(logger.info).mock.calls.flat().join('\n');
  expect(lines).toContain('Go module: /consumer/go.mod');
  expect(lines).toContain('Bundle: shipping:assemble');
  expect(lines).toContain('pnpm nx run client:generate-go');
  expect(lines).toContain('pnpm nx run client:verify-go');
  expect(lines).toContain('oapi-codegen: 2.9.0 (binary, tools/oapi-codegen)');
  expect(vi.mocked(logger.warn).mock.calls.flat().join('\n')).toMatch(
    /consumer configuration.*app:build.*generate-go.*--consumer=app --generated=client --targets=build/,
  );
  expect(vi.mocked(logger.warn).mock.calls.flat().join('\n')).toMatch(
    /consumer configuration.*app:compile.*generate-go.*--consumer=app --generated=client --targets=compile/,
  );
});
