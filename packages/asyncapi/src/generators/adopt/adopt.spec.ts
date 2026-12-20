import { writeJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { expect, it } from 'vitest';
import adopt from './adopt';

it('leaves the workspace unchanged when a legacy contract has a missing local reference', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'legacy/project.json', {
    name: 'legacy',
    targets: { test: { command: 'echo test' } },
  });
  tree.write(
    'legacy/asyncapi.yaml',
    'asyncapi: 3.0.0\ninfo: { title: Legacy, version: 1.0.0 }\nchannels:\n  status:\n    $ref: ./missing.yaml\n',
  );
  const before = tree.listChanges();
  await expect(
    adopt(tree, { project: 'legacy', entry: 'asyncapi.yaml' }),
  ).rejects.toThrow(/missing\.yaml/);
  expect(tree.listChanges()).toEqual(before);
});

it('rejects duplicate AsyncAPI metadata declarations before updating either manifest', async () => {
  const tree = createTreeWithEmptyWorkspace();
  const metadata = { asyncapi: { entry: 'asyncapi.yaml' } };
  writeJson(tree, 'legacy/project.json', { name: 'legacy', metadata });
  writeJson(tree, 'legacy/package.json', { name: 'legacy', nx: { metadata } });
  const before = tree.listChanges();
  await expect(
    adopt(tree, { project: 'legacy', entry: 'asyncapi.yaml' }),
  ).rejects.toThrow(/declares metadata.asyncapi in both/);
  expect(tree.listChanges()).toEqual(before);
});
