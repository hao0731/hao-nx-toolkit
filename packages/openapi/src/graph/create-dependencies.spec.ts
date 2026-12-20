import type { CreateDependenciesContext } from '@nx/devkit';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDependencies } from '../index';

let context: CreateDependenciesContext;

beforeEach(() => {
  const fileMap = { nonProjectFiles: [], projectFileMap: {} };
  context = {
    workspaceRoot: mkdtempSync(join(tmpdir(), 'openapi-dependencies-')),
    nxJsonConfiguration: {},
    externalNodes: {},
    projects: {
      auth: {
        root: 'contracts/auth',
        metadata: { openapi: { entry: 'spec.yaml' } },
        targets: { lint: { executor: '@hao-nx-toolkit/openapi:lint' } },
      },
      shared: { root: 'shared' },
    },
    fileMap,
    filesToProcess: fileMap,
  };
  write('auth', 'contracts/auth/redocly.yaml', 'extends: [recommended]');
});
afterEach(() =>
  rmSync(context.workspaceRoot, { recursive: true, force: true }),
);

function write(project: string | undefined, file: string, text: string): void {
  const path = join(context.workspaceRoot, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  if (project) {
    (context.fileMap.projectFileMap[project] ??= []).push({ file, hash: text });
  }
}

describe('Contract source ownership', () => {
  it('rejects a bundle output that would overwrite a referenced contract fragment', async () => {
    write('auth', 'contracts/auth/spec.yaml', '$ref: "./openapi.yaml"');
    write('auth', 'contracts/auth/openapi.yaml', 'type: string');
    context.projects.auth.targets = {
      ...context.projects.auth.targets,
      bundle: {
        executor: '@hao-nx-toolkit/openapi:bundle',
        outputs: ['{workspaceRoot}/contracts/auth/openapi.yaml'],
      },
    };

    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(/auth:bundle.*overlaps.*contracts\/auth\/openapi.yaml/);
  });

  it('rejects a bundle output declared as additional Redocly rule data', async () => {
    write('auth', 'contracts/auth/spec.yaml', 'openapi: 3.0.3');
    context.projects.auth.metadata = {
      openapi: { entry: 'spec.yaml', additionalInputs: ['rules/**/*.yaml'] },
    };
    context.projects.auth.targets = {
      ...context.projects.auth.targets,
      bundle: {
        executor: '@hao-nx-toolkit/openapi:bundle',
        outputs: ['{projectRoot}/rules/nested/data.yaml'],
      },
    };

    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(/auth:bundle.*overlaps.*additionalInputs/);
  });

  it('requires an explicit Nx dependency for a local reference owned by another project', async () => {
    write(
      'auth',
      'contracts/auth/spec.yaml',
      'openapi: 3.0.3\n$ref: ../../shared/token.yaml',
    );
    write('shared', 'shared/token.yaml', 'type: string');
    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(
      /contracts\/auth\/spec.yaml.*shared\/token.yaml.*implicitDependencies.*shared/,
    );

    context.projects.auth.implicitDependencies = ['shared'];
    expect(await createDependencies(undefined, context)).toEqual([]);
  });

  it('rejects a rule file that Redocly can see but Nx excludes from hashing', async () => {
    write('auth', 'contracts/auth/spec.yaml', 'openapi: 3.0.3');
    write('auth', 'contracts/auth/redocly.yaml', 'plugins: [./extensions.cjs]');
    write(
      undefined,
      'contracts/auth/extensions.cjs',
      'module.exports = {id: "local"}',
    );

    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(
      /contracts\/auth\/redocly.yaml.*extensions.cjs.*cannot be tracked.*ignore/,
    );

    write(
      'auth',
      'contracts/auth/extensions.cjs',
      'module.exports = {id: "local"}',
    );
    expect(await createDependencies(undefined, context)).toEqual([]);
  });

  it('reports a collision if another Nx plugin replaces the configured breaking target', async () => {
    write('auth', 'contracts/auth/spec.yaml', 'openapi: 3.0.3');
    context.nxJsonConfiguration.plugins = [
      {
        plugin: '@hao-nx-toolkit/openapi',
        options: { breakingTargetName: 'compatibility' },
      },
    ];
    context.projects.auth.targets = {
      lint: { executor: '@hao-nx-toolkit/openapi:lint' },
      bundle: { executor: '@hao-nx-toolkit/openapi:bundle' },
      compatibility: {
        executor: 'nx:run-commands',
        options: { command: 'echo alternate' },
      },
    };

    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(
      /contracts\/auth.*auth:compatibility.*breakingTargetName/,
    );
  });

  it.each([
    ['assemble', 'verify-spec'],
    ['compare-spec', 'assemble'],
  ])(
    'rejects an effective %s target that drops its %s prerequisite',
    async (target, prerequisite) => {
      write('auth', 'contracts/auth/spec.yaml', 'openapi: 3.0.3');
      context.nxJsonConfiguration.plugins = [
        {
          plugin: '@hao-nx-toolkit/openapi',
          options: {
            lintTargetName: 'verify-spec',
            bundleTargetName: 'assemble',
            breakingTargetName: 'compare-spec',
          },
        },
      ];
      context.projects.auth.targets = {
        'verify-spec': { executor: '@hao-nx-toolkit/openapi:lint' },
        assemble: {
          executor: '@hao-nx-toolkit/openapi:bundle',
          dependsOn: ['verify-spec'],
          outputs: ['{workspaceRoot}/dist/auth.yaml'],
        },
        'compare-spec': {
          executor: '@hao-nx-toolkit/openapi:breaking',
          dependsOn: ['assemble'],
        },
      };
      context.projects.auth.targets[target].dependsOn = ['^' + prerequisite];

      await expect(async () =>
        createDependencies(undefined, context),
      ).rejects.toThrow(
        'auth:' + target + ' must depend directly on auth:' + prerequisite,
      );
    },
  );

  it('prevents a cached target from dropping the dependency fileset', async () => {
    write('auth', 'contracts/auth/spec.yaml', 'openapi: 3.0.3');
    context.projects.auth.targets = {
      lint: {
        executor: '@hao-nx-toolkit/openapi:lint',
        cache: true,
        inputs: ['{projectRoot}/project.json'],
      },
    };
    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(/auth:lint.*inputs.*inferred.*cache.*false/);
  });

  it('rejects a remote reference reached through a declared shared schema', async () => {
    context.projects.auth.implicitDependencies = ['shared'];
    write(
      'auth',
      'contracts/auth/spec.yaml',
      '$ref: "../../shared/token fields.yaml#/Token"',
    );
    write(
      'shared',
      'shared/token fields.yaml',
      'Token: {$ref: "https://example.com/schema.yaml"}',
    );
    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(
      /shared\/token fields.yaml.*remote.*workspace-local file/,
    );
  });

  it('accepts cycles between tracked files reached from the entry', async () => {
    write('auth', 'contracts/auth/spec.yaml', '$ref: "./recursive.yaml"');
    write('auth', 'contracts/auth/recursive.yaml', '$ref: "./spec.yaml"');
    expect(await createDependencies(undefined, context)).toEqual([]);
  });

  it('rejects an existing shared schema missing from the Nx file map', async () => {
    context.projects.auth.implicitDependencies = ['shared'];
    write(
      'auth',
      'contracts/auth/spec.yaml',
      '$ref: "../../shared/ignored.yaml"',
    );
    write(undefined, 'shared/ignored.yaml', 'type: string');
    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(/shared\/ignored.yaml.*cannot be tracked.*nxignore/);
  });
});
