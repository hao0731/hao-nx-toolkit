import { readNxJson, updateNxJson, readJson, getProjects } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import init from './init';

const plugin = '@hao-nx-toolkit/protobuf';

describe('Protobuf init', () => {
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

it('pins workspace-local Buf and respects skipInstall', async () => {
  const tree = createTreeWithEmptyWorkspace();
  expect(
    await init(tree, { skipInstall: true, skipFormat: true }),
  ).toBeUndefined();
  expect(readJson(tree, 'package.json').devDependencies).toMatchObject({
    '@bufbuild/buf': '1.76.0',
  });
  const previous = tree.read('package.json');
  await init(tree, { skipInstall: true, skipFormat: true });
  expect(tree.read('package.json')).toEqual(previous);
});

it('enables a single uncached governance target on an already initialized workspace', async () => {
  const tree = createTreeWithEmptyWorkspace();
  const options = { skipInstall: true, skipFormat: true };
  await init(tree, options);
  await init(tree, { ...options, governance: true });
  const governance = getProjects(tree).get('protobuf-governance');
  expect(governance?.targets?.['check-deletions']).toEqual({
    executor: '@hao-nx-toolkit/protobuf:check-deletions',
    cache: false,
  });
  const config = tree.read('protobuf-governance/project.json');
  await init(tree, { ...options, governance: true });
  expect(tree.read('protobuf-governance/project.json')).toEqual(config);
  expect(readNxJson(tree)?.plugins).toEqual([{ plugin }]);
});

it('rejects a continuous deletion check before creating governance', async () => {
  const tree = createTreeWithEmptyWorkspace();
  updateNxJson(tree, {
    plugins: [{ plugin, options: { checkDeletionsTargetName: 'audit' } }],
    targetDefaults: {
      audit: [
        { filter: { projects: ['protobuf-governance'] }, continuous: true },
      ],
    },
  });
  const before = tree.listChanges();
  await expect(
    init(tree, { governance: true, skipFormat: true }),
  ).rejects.toThrow(/governance.*must remain uncached and run to completion/i);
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
    const project = readJson(tree, 'protobuf-governance/project.json');
    if (tags) expect(project.tags).toEqual(['team:shop', 'role:ci']);
    else expect(project).not.toHaveProperty('tags');
  }
});
