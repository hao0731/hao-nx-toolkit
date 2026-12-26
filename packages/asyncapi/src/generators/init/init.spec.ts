import {
  readProjectConfiguration,
  readJson,
  readNxJson,
  updateNxJson,
} from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import init from './init';

const plugin = '@hao-nx-toolkit/asyncapi';

describe('AsyncAPI init', () => {
  it('declares pinned validation and compatibility tools without scheduling installation when skipped', async () => {
    const tree = createTreeWithEmptyWorkspace();
    const result = await init(tree, { skipFormat: true, skipInstall: true });

    expect(result).toBeUndefined();
    expect(readJson(tree, 'package.json').devDependencies).toMatchObject({
      '@asyncapi/parser': '3.6.6',
      '@asyncapi/bundler': '1.1.1',
      '@asyncapi/diff': '0.6.1',
      '@stoplight/spectral-cli': '6.17.1',
    });
    expect(readJson(tree, 'package.json').devDependencies).not.toHaveProperty(
      '@asyncapi/modelina',
    );
  });

  it('enables governance after initialization and preserves the resulting project on rerun', async () => {
    const tree = createTreeWithEmptyWorkspace();
    await init(tree, { skipFormat: true, skipInstall: true });
    const options = { governance: true, skipInstall: true, skipFormat: true };
    await init(tree, options);
    const before = tree.listChanges();
    expect(readProjectConfiguration(tree, 'asyncapi-governance')).toMatchObject(
      {
        root: 'asyncapi-governance',
        metadata: { asyncapiGovernance: true },
      },
    );
    await init(tree, options);
    expect(tree.listChanges()).toEqual(before);
  });

  it('registers the plugin once while preserving existing plugin configuration', async () => {
    const tree = createTreeWithEmptyWorkspace();
    const existing = { plugin: '@nx/js/typescript', include: ['packages/**'] };
    updateNxJson(tree, { plugins: [existing] });

    await init(tree, { skipFormat: true });
    expect(readNxJson(tree)?.plugins).toEqual([existing, { plugin }]);

    await init(tree, { skipFormat: true });
    expect(readNxJson(tree)?.plugins).toEqual([existing, { plugin }]);
  });
});

it('rejects a filtered default that would cache the renamed governance task before writing', async () => {
  const tree = createTreeWithEmptyWorkspace();
  updateNxJson(tree, {
    plugins: [{ plugin, options: { checkDeletionsTargetName: 'audit' } }],
    targetDefaults: {
      audit: [{ filter: { projects: ['tag:role:production'] }, cache: true }],
    },
  });
  const before = tree.listChanges();

  await expect(
    init(tree, {
      governance: true,
      skipInstall: true,
      skipFormat: true,
      tags: 'role:production',
    }),
  ).rejects.toThrow(/audit.*uncached/);
  expect(tree.listChanges()).toEqual(before);
});

it('does not apply newly requested tags to an existing untagged governance project', async () => {
  const tree = createTreeWithEmptyWorkspace();
  const options = { governance: true, skipFormat: true, skipInstall: true };
  await init(tree, options);
  updateNxJson(tree, {
    ...readNxJson(tree),
    targetDefaults: {
      'check-deletions': [
        { filter: { projects: ['tag:team:billing'] }, cache: true },
      ],
    },
  });
  const before = tree.listChanges();
  await init(tree, { ...options, tags: 'team:billing' });
  expect(tree.listChanges()).toEqual(before);
});

it('rejects governance outside the plugin scope before writing', async () => {
  const tree = createTreeWithEmptyWorkspace();
  updateNxJson(tree, { plugins: [{ plugin, include: ['contracts/**'] }] });
  const before = tree.listChanges();

  await expect(
    init(tree, { governance: true, skipInstall: true, skipFormat: true }),
  ).rejects.toThrow(/include asyncapi-governance\/project.json/);
  expect(tree.listChanges()).toEqual(before);
});

it('rejects reuse of a governance project excluded by the plugin configuration', async () => {
  const tree = createTreeWithEmptyWorkspace();
  const options = { governance: true, skipInstall: true, skipFormat: true };
  await init(tree, options);
  updateNxJson(tree, { plugins: [{ plugin, include: ['contracts/**'] }] });
  const before = tree.listChanges();

  await expect(init(tree, options)).rejects.toThrow(
    /include asyncapi-governance\/project.json/,
  );
  expect(tree.listChanges()).toEqual(before);
});

it('only writes user-supplied tags on new governance projects', async () => {
  for (const tags of [undefined, 'team:shop, role:ci, team:shop']) {
    const tree = createTreeWithEmptyWorkspace();
    await init(tree, {
      governance: true,
      skipInstall: true,
      skipFormat: true,
      tags,
    });
    const project = readJson(tree, 'asyncapi-governance/project.json');
    if (tags) expect(project.tags).toEqual(['team:shop', 'role:ci']);
    else expect(project).not.toHaveProperty('tags');
  }
});
