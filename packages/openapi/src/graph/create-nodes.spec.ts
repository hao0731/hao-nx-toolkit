import type { CreateNodesResult, NxJsonConfiguration } from '@nx/devkit';
import { minimatch } from 'minimatch';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNodesV2 } from '../index';

let workspaceRoot: string;
let files: string[];

beforeEach(() => {
  workspaceRoot = mkdtempSync(join(tmpdir(), 'openapi-inference-'));
  files = [];
});
afterEach(() => rmSync(workspaceRoot, { recursive: true, force: true }));

function write(path: string, contents: object | string): void {
  files.push(path);
  const target = join(workspaceRoot, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(
    target,
    typeof contents === 'string' ? contents : JSON.stringify(contents),
  );
}

async function projects(
  options?: unknown,
  nxJsonConfiguration: NxJsonConfiguration = {},
) {
  const [glob, createNodes] = createNodesV2;
  const result = await createNodes(
    files.filter((file) => minimatch(file, glob, { dot: true })),
    options,
    {
      workspaceRoot,
      nxJsonConfiguration,
    },
  );
  return Object.assign(
    {},
    ...result.map(([, value]) => value.projects),
  ) as NonNullable<CreateNodesResult['projects']>;
}

describe('Core project inference', () => {
  it('adds lint and its dependent bundle to a contract registered in project metadata', async () => {
    write('contracts/shipping/project.json', {
      name: 'shipping-api',
      metadata: { openapi: { entry: 'spec.yaml' } },
    });
    write('contracts/shipping/spec.yaml', 'openapi: 3.0.3');
    expect((await projects())['contracts/shipping']?.targets).toMatchObject({
      lint: {
        executor: '@hao-nx-toolkit/openapi:lint',
        cache: true,
        outputs: [],
      },
      bundle: {
        executor: '@hao-nx-toolkit/openapi:bundle',
        dependsOn: ['lint'],
        cache: true,
        outputs: ['{workspaceRoot}/dist/contracts/shipping-api/openapi.yaml'],
      },
    });
  });

  it('hashes contract and dependency sources even when a workspace default input is narrow', async () => {
    write('contracts/shipping/project.json', {
      name: 'shipping-api',
      metadata: {
        openapi: {
          entry: 'spec.yaml',
          additionalInputs: [
            'rules/**/*',
            '{workspaceRoot}/shared/global.yaml',
          ],
        },
      },
    });
    const result = await projects(undefined, {
      namedInputs: { default: ['{projectRoot}/project.json'] },
    });
    const targets = result['contracts/shipping']?.targets;
    for (const name of ['lint', 'bundle']) {
      expect(targets?.[name].inputs).toEqual(
        expect.arrayContaining([
          '{projectRoot}/**/*',
          '^{projectRoot}/**/*',
          '{projectRoot}/rules/**/*',
          '{workspaceRoot}/shared/global.yaml',
          { externalDependencies: ['@redocly/cli', '@hao-nx-toolkit/openapi'] },
          {
            runtime:
              'node -p "process.version + process.platform + process.arch"',
          },
        ]),
      );
    }
  });

  it('rejects turning on cache for the breaking executor with a moving ref', async () => {
    write('contracts/shipping/project.json', {
      name: 'shipping-api',
      metadata: { openapi: { entry: 'spec.yaml' } },
      targets: {
        breaking: { executor: '@hao-nx-toolkit/openapi:breaking', cache: true },
      },
    });
    await expect(projects()).rejects.toThrow(
      /shipping-api.*breaking.*must not be cached/,
    );
  });

  it('reports collisions with explicitly authored targets and suggests renaming', async () => {
    write('contracts/shipping/project.json', {
      name: 'shipping-api',
      metadata: { openapi: { entry: 'spec.yaml' } },
      targets: { lint: { command: 'echo existing lint' } },
    });
    await expect(projects()).rejects.toThrow(
      /contracts\/shipping\/project\.json.*shipping-api.*lint.*lintTargetName/,
    );
  });

  it.each([
    { scripts: { lint: 'node --version' }, nx: {} },
    { scripts: {}, nx: { targets: { lint: { command: 'node --version' } } } },
  ])(
    'retains a package contract when its authored lint conflicts (%j)',
    async ({ scripts, nx }) => {
      const file = 'contracts/shipping/package.json';
      const openapi = {
        entry: 'api.yaml',
        additionalInputs: ['{workspaceRoot}/shared.yaml'],
      };
      write(file, {
        name: '@demo/shipping',
        scripts,
        nx: { ...nx, metadata: { openapi } },
      });
      const inferred = (await projects({ onGraphError: 'report' }))[
        'contracts/shipping'
      ];
      expect(inferred).toMatchObject({
        name: '@demo/shipping',
        metadata: {
          openapi,
          openapiContractSource: file,
          contractDiagnostics: {
            openapi: [
              {
                code: 'OPENAPI_GRAPH_TARGET',
                file,
                message: expect.stringContaining('lintTargetName'),
              },
            ],
          },
        },
      });
      expect(inferred.targets).toBeUndefined();
    },
  );

  it('discovers YAML and JSON entrypoints only within opted-in source roots', async () => {
    write('contracts/yaml/openapi.yaml', 'openapi: 3.0.3');
    write('contracts/yml/openapi.yml', 'openapi: 3.0.3');
    write('contracts/json/openapi.json', { openapi: '3.0.3' });
    write('contracts/config-only/redocly.yaml', 'extends: [recommended]');
    write('contracts/fixtures/demo/openapi.yaml', 'ignored');
    write('contracts/generated/demo/openapi.yaml', 'ignored');
    write('contracts/dist/demo/openapi.yaml', 'ignored');
    write('contracts/artifacts/demo/openapi.yaml', 'ignored');
    write('outside/openapi.yaml', 'ignored');
    expect(await projects()).toEqual({});
    expect(
      await projects({
        include: ['contracts/**'],
        bundleDirectory: 'contracts/artifacts',
      }),
    ).toMatchObject({
      'contracts/yaml': {
        name: 'yaml',
        metadata: { openapi: { entry: 'openapi.yaml' } },
      },
      'contracts/yml': {
        name: 'yml',
        metadata: { openapi: { entry: 'openapi.yml' } },
      },
      'contracts/json': {
        name: 'json',
        metadata: { openapi: { entry: 'openapi.json' } },
      },
    });
    expect(
      Object.keys(
        await projects({
          include: ['contracts/**'],
          bundleDirectory: 'contracts/artifacts',
        }),
      ).sort(),
    ).toEqual(['contracts/json', 'contracts/yaml', 'contracts/yml']);
  });

  it('infers targets without assigning tags to a standalone contract', async () => {
    write('contracts/shipping/openapi.yaml', 'openapi: 3.0.3');
    const inferred = await projects({ include: ['contracts/**'] });
    expect(inferred['contracts/shipping']?.targets?.bundle).toBeDefined();
    expect(inferred['contracts/shipping']).not.toHaveProperty('tags');
  });

  it('uses the explicit package project metadata and its scoped name', async () => {
    write('contracts/shipping/package.json', {
      name: '@demo/shipping',
      nx: { metadata: { openapi: { entry: 'shipping.json' } } },
    });
    write('contracts/shipping/openapi.yaml', 'openapi: 3.0.3');
    const inferred = await projects({ include: ['contracts/**'] });
    expect(inferred['contracts/shipping']?.targets?.bundle?.outputs).toEqual([
      '{workspaceRoot}/dist/contracts/~4064656d6f2f7368697070696e67/openapi.yaml',
    ]);
    expect(inferred['contracts/shipping']).toMatchObject({
      name: '@demo/shipping',
      metadata: { openapi: { entry: 'shipping.json' } },
    });
  });

  it('detects package scripts which already own an inferred target name', async () => {
    write('contracts/shipping/project.json', {
      name: 'shipping-api',
      metadata: { openapi: { entry: 'spec.yaml' } },
    });
    write('contracts/shipping/package.json', {
      name: 'shipping-package',
      scripts: { lint: 'echo existing lint' },
    });
    await expect(projects()).rejects.toThrow(
      /contracts\/shipping\/package\.json.*shipping-api.*lint.*lintTargetName/,
    );
  });

  it('rejects duplicate names before two discovered projects can claim the same bundle', async () => {
    write('contracts/internal/shipping/openapi.yaml', 'openapi: 3.0.3');
    write('contracts/public/shipping/openapi.yaml', 'openapi: 3.0.3');
    await expect(projects({ include: ['contracts/**'] })).rejects.toThrow(
      /contracts\/public\/shipping\/openapi\.yaml.*"shipping".*contracts\/internal\/shipping\/openapi\.yaml.*project\.json/,
    );
  });

  it('rejects metadata which points through a symlink outside the contract root', async () => {
    write('contracts/shipping/project.json', {
      name: 'shipping-api',
      metadata: { openapi: { entry: 'outside.yaml' } },
    });
    write('outside.yaml', 'openapi: 3.0.3');
    symlinkSync(
      join(workspaceRoot, 'outside.yaml'),
      join(workspaceRoot, 'contracts/shipping/outside.yaml'),
      'file',
    );
    await expect(projects()).rejects.toThrow(
      /contracts\/shipping\/project\.json.*entry.*outside/,
    );
  });

  it('honors custom target names and an explicit entry even with competing conventional filenames', async () => {
    write('contracts/shipping/project.json', {
      name: 'shipping-api',
      metadata: { openapi: { entry: 'spec.yaml' } },
      targets: { lint: { command: 'echo existing lint' } },
    });
    write('contracts/shipping/openapi.yaml', 'ignored');
    write('contracts/shipping/openapi.json', 'ignored');
    const result = await projects({
      include: ['contracts/**'],
      lintTargetName: 'verify-api',
      bundleTargetName: 'assemble-api',
      breakingTargetName: 'check-api-compat',
      bundleDirectory: 'outputs with spaces',
    });
    expect(Object.keys(result)).toEqual(['contracts/shipping']);
    expect(result['contracts/shipping']?.targets).toMatchObject({
      'verify-api': {
        executor: '@hao-nx-toolkit/openapi:lint',
        cache: true,
        outputs: [],
      },
      'check-api-compat': {
        executor: '@hao-nx-toolkit/openapi:breaking',
        cache: false,
        dependsOn: ['assemble-api'],
      },
      'assemble-api': {
        executor: '@hao-nx-toolkit/openapi:bundle',
        dependsOn: ['verify-api'],
        cache: true,
        outputs: [
          '{workspaceRoot}/outputs with spaces/shipping-api/openapi.yaml',
        ],
      },
    });
  });

  it('reports duplicate Core plugin registrations in nx.json', async () => {
    const plugin = '@hao-nx-toolkit/openapi';
    const config = {
      plugins: [plugin, { plugin, options: { bundleTargetName: 'archive' } }],
    };
    await expect(projects(undefined, config)).rejects.toThrow(
      /nx.json.*multiple.*registrations/,
    );
  });

  it('does not widen discovery when an include pattern begins with an exclamation mark', async () => {
    write('outside/openapi.yaml', 'openapi: 3.0.3');
    expect(await projects({ include: ['!contracts/**'] })).toEqual({});
  });
});
