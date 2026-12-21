import { readJson, updateJson, writeJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { describe, expect, it } from 'vitest';
import initGenerator from './init';

describe('OpenAPI init generator', () => {
  it('registers Core without installing the Go adapter or creating a governance project by default', async () => {
    const tree = createTreeWithEmptyWorkspace({ formatter: 'prettier' });

    await initGenerator(tree, { skipInstall: true });

    expect(readJson(tree, 'nx.json').plugins).toEqual([
      { plugin: '@hao-nx-toolkit/openapi' },
    ]);
    const manifest = readJson(tree, 'package.json');
    expect(
      manifest.dependencies?.['@hao-nx-toolkit/openapi-go'],
    ).toBeUndefined();
    expect(
      manifest.devDependencies?.['@hao-nx-toolkit/openapi-go'],
    ).toBeUndefined();
    expect(tree.exists('openapi-governance/project.json')).toBe(false);
  });
  it('writes the Core registration when it scaffolds governance in a workspace without nx.json', async () => {
    const tree = createTreeWithEmptyWorkspace({ formatter: 'prettier' });
    tree.delete('nx.json');
    await initGenerator(tree, { governance: true, skipInstall: true });

    expect(tree.exists('openapi-governance/project.json')).toBe(true);
    expect(tree.read('nx.json', 'utf8')).toBeTruthy();
    expect(readJson(tree, 'nx.json').plugins).toEqual([
      { plugin: '@hao-nx-toolkit/openapi' },
    ]);
  });
  it('pins Redocly in the workspace and skips package installation when requested', async () => {
    const tree = createTreeWithEmptyWorkspace({ formatter: 'prettier' });

    const install = await initGenerator(tree, { skipInstall: true });

    expect(readJson(tree, 'package.json').devDependencies).toMatchObject({
      '@redocly/cli': '2.97.0',
    });
    expect(install).toBeUndefined();
  });
  it('preserves an existing compatible Redocly range and plugin configuration on repeat initialization', async () => {
    const tree = createTreeWithEmptyWorkspace({ formatter: 'prettier' });
    const nx = {
      plugins: [
        'other-plugin',
        {
          plugin: '@hao-nx-toolkit/openapi',
          options: { bundleTargetName: 'openapi-bundle' },
          include: ['contracts/**'],
        },
      ],
    };
    writeJson(tree, 'nx.json', nx);
    updateJson(tree, 'package.json', (manifest) => ({
      ...manifest,
      dependencies: { ...manifest.dependencies, '@redocly/cli': '^2.95.0' },
    }));
    const originalManifest = tree.read('package.json', 'utf-8');

    for (let run = 0; run < 2; run++) {
      expect(await initGenerator(tree)).toBeUndefined();
      expect(readJson(tree, 'nx.json')).toEqual(nx);
      expect(tree.read('package.json', 'utf-8')).toBe(originalManifest);
    }
  });
  it('leaves the workspace untouched when Redocly is incompatible', async () => {
    const tree = createTreeWithEmptyWorkspace({ formatter: 'prettier' });
    updateJson(tree, 'package.json', (manifest) => ({
      ...manifest,
      devDependencies: {
        ...manifest.devDependencies,
        '@redocly/cli': '^1.34.0',
      },
    }));
    const originalChanges = tree.listChanges();

    await expect(initGenerator(tree)).rejects.toThrow(
      '@redocly/cli must use a compatible 2.x version',
    );

    expect(tree.listChanges()).toEqual(originalChanges);
  });
  it('creates a tracked governance project with an uncached deletion check', async () => {
    const tree = createTreeWithEmptyWorkspace({ formatter: 'prettier' });
    const options = { governance: true, skipInstall: true };

    await initGenerator(tree, options);

    const project = readJson(tree, 'openapi-governance/project.json');
    expect(project).toMatchObject({
      name: 'openapi-governance',
      targets: {
        'check-deletions': {
          executor: '@hao-nx-toolkit/openapi:check-deletions',
          cache: false,
        },
      },
    });
    const initializedChanges = tree.listChanges();
    await initGenerator(tree, options);
    expect(tree.listChanges()).toEqual(initializedChanges);
  });
  it.each([
    [
      'the governance project name',
      'tools/reporting/project.json',
      { name: 'openapi-governance' },
    ],
    [
      'the governance directory',
      'openapi-governance/project.json',
      { name: 'unrelated' },
    ],
  ])(
    'preserves project settings when %s is already in use',
    async (_reason, path, config) => {
      const tree = createTreeWithEmptyWorkspace({ formatter: 'prettier' });
      writeJson(tree, path, config);
      const existingChanges = tree.listChanges();

      await expect(initGenerator(tree, { governance: true })).rejects.toThrow(
        'Cannot create the openapi-governance project',
      );

      expect(tree.listChanges()).toEqual(existingChanges);
    },
  );
  it('honors skipFormat and otherwise uses the workspace formatter', async () => {
    const formatted = createTreeWithEmptyWorkspace({ formatter: 'prettier' });
    const skipped = createTreeWithEmptyWorkspace({ formatter: 'prettier' });
    for (const tree of [formatted, skipped]) {
      writeJson(tree, '.prettierrc', { tabWidth: 4 });
      updateJson(tree, 'package.json', (manifest) => ({
        ...manifest,
        devDependencies: { ...manifest.devDependencies, prettier: '3.9.9' },
      }));
    }

    await initGenerator(formatted, { skipInstall: true });
    await initGenerator(skipped, { skipInstall: true, skipFormat: true });

    expect(formatted.read('nx.json', 'utf-8')).toContain('\n    "plugins": [');
    expect(skipped.read('nx.json', 'utf-8')).toContain('\n  "plugins": [');
  });
});

it.each(['openapi-governance/project.json', 'nx.json', 'package.json'])(
  'leaves the tree untouched if initialization would write ignored %s',
  async (path) => {
    const tree = createTreeWithEmptyWorkspace();
    tree.write('.nxignore', `/${path}\n`);
    const before = tree.listChanges();

    await expect(
      initGenerator(tree, {
        governance: true,
        skipInstall: true,
        skipFormat: true,
      }),
    ).rejects.toThrow('because it is ignored by Nx');
    expect(tree.listChanges()).toEqual(before);
  },
);

it('only writes user-supplied tags on new governance projects', async () => {
  for (const tags of [undefined, 'team:shop, role:ci, team:shop']) {
    const tree = createTreeWithEmptyWorkspace();
    await initGenerator(tree, {
      governance: true,
      skipInstall: true,
      skipFormat: true,
      tags,
    });
    const project = readJson(tree, 'openapi-governance/project.json');
    if (tags) expect(project.tags).toEqual(['team:shop', 'role:ci']);
    else expect(project).not.toHaveProperty('tags');
  }
});
