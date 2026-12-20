import {
  createProjectGraphAsync,
  logger,
  writeJson,
  type ProjectGraph,
} from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { getOasdiffVersion } from '../../tools/oasdiff';
import { resolveRedocly } from '../../tools/redocly';
import doctor from './doctor';

vi.mock('@nx/devkit', async (load) => ({
  ...(await load<typeof import('@nx/devkit')>()),
  createProjectGraphAsync: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn() },
}));
vi.mock('../../tools/oasdiff', () => ({ getOasdiffVersion: vi.fn() }));
vi.mock('../../tools/redocly', () => ({ resolveRedocly: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

it('labels failures to spawn a missing oasdiff as missing tooling alongside the install hint', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', { plugins: ['@hao-nx-toolkit/openapi'] });
  vi.mocked(createProjectGraphAsync).mockResolvedValue({
    nodes: {},
    dependencies: {},
  });
  vi.mocked(resolveRedocly).mockReturnValue({
    bin: 'redocly',
    version: '2.97.0',
  });
  vi.mocked(getOasdiffVersion).mockImplementation(() => {
    const cause = Object.assign(new Error('spawnSync oasdiff ENOENT'), {
      code: 'ENOENT',
    });
    throw new Error(
      'Cannot run oasdiff (oasdiff). Install oasdiff 1.46.0 and add it to PATH.',
      { cause },
    );
  });
  await doctor(tree);
  expect(vi.mocked(logger.warn).mock.calls.flat().join('\n')).toMatch(
    /tool missing.*oasdiff.*Install oasdiff 1\.46\.0/,
  );
});

it('reports custom target names, bundle destination, configured tool and unavailable file baseline without editing the workspace', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'openapi-doctor-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const tree = Object.assign(createTreeWithEmptyWorkspace(), { root });
  writeJson(tree, 'nx.json', {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/openapi',
        options: {
          lintTargetName: 'verify-api',
          bundleTargetName: 'assemble',
          breakingTargetName: 'compare-api',
          bundleDirectory: 'contract bundles',
        },
      },
    ],
  });
  const graph: ProjectGraph = {
    nodes: {
      shipping: {
        name: 'shipping',
        type: 'lib',
        data: {
          root: 'services/shipping',
          metadata: { openapi: { entry: 'swagger.yml' } },
          targets: {
            assemble: {
              executor: '@hao-nx-toolkit/openapi:bundle',
              outputs: [
                '{workspaceRoot}/contract bundles/shipping/openapi.yaml',
              ],
            },
            'compare-api': {
              executor: '@hao-nx-toolkit/openapi:breaking',
              options: {
                baselineFile: 'missing.yaml',
                oasdiffBinary: '/custom/oasdiff',
              },
            },
          },
        },
      },
    },
    dependencies: {},
  };
  vi.mocked(createProjectGraphAsync).mockResolvedValue(graph);
  vi.mocked(resolveRedocly).mockReturnValue({
    bin: 'redocly',
    version: '2.97.0',
  });
  vi.mocked(getOasdiffVersion).mockReturnValue('1.46.0');
  const before = tree.listChanges();
  await doctor(tree);
  const lines = vi.mocked(logger.info).mock.calls.flat().join('\n');
  expect(lines).toContain('verify-api, assemble, compare-api');
  expect(lines).toContain('contract bundles/shipping/openapi.yaml');
  expect(lines).toContain('pnpm nx run shipping:compare-api');
  expect(lines).toContain('oasdiff (/custom/oasdiff): 1.46.0');
  expect(vi.mocked(logger.warn).mock.calls.flat().join('\n')).toMatch(
    /baseline unavailable.*missing\.yaml/,
  );
  expect(tree.listChanges()).toEqual(before);
});
