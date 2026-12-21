import { readJson, writeJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { expect, it } from 'vitest';
import contract from './contract';

it('adds AsyncAPI metadata at the default contract location', async () => {
  const tree = createTreeWithEmptyWorkspace();
  await contract(tree, { name: 'shipping-events' });
  const project = 'contracts/asyncapi/shipping-events/project.json';
  expect(tree.exists(project)).toBe(true);
  expect(readJson(tree, project).metadata.asyncapi).toEqual({
    entry: 'asyncapi.yaml',
    ruleset: '.spectral.yaml',
  });
});

it('rejects an occupied directory without partially writing a scaffold', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'contracts/existing/project.json', {
    name: 'existing',
    tags: ['scope:shared', 'role:production'],
  });
  tree.write('contracts/existing/.gitignore', 'local.yml\n');
  const before = tree.listChanges();
  await expect(
    contract(tree, { name: 'new-events', directory: 'contracts/existing' }),
  ).rejects.toThrow(/path is in use/);
  expect(tree.listChanges()).toEqual(before);
});

it.each([
  { bundleDirectory: 'contracts/asyncapi', peer: undefined },
  { bundleDirectory: 'artifacts', peer: 'artifacts/events' },
])(
  'preflights the bundle path before scaffolding (%j)',
  async ({ bundleDirectory, peer }) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'nx.json', {
      plugins: [
        { plugin: '@hao-nx-toolkit/asyncapi', options: { bundleDirectory } },
      ],
    });
    if (peer) writeJson(tree, peer + '/project.json', { name: 'peer' });
    const before = tree.listChanges();
    await expect(contract(tree, { name: 'events' })).rejects.toThrow(
      /events:bundle bundle output .* overlaps/,
    );
    expect(tree.listChanges()).toEqual(before);
  },
);
