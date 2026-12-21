import {
  addProjectConfiguration,
  readProjectConfiguration,
  updateNxJson,
} from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import contract from './contract';

it('creates a standalone proto3 contract in its protocol directory', async () => {
  const tree = createTreeWithEmptyWorkspace();
  await contract(tree, { name: 'stock-api' });
  expect(tree.read('contracts/protobuf/stock-api/buf.yaml', 'utf8')).toContain(
    'version: v2',
  );
  expect(readProjectConfiguration(tree, 'stock-api')).toMatchObject({
    metadata: { protobuf: { config: 'buf.yaml' } },
  });
  expect(
    tree.read('contracts/protobuf/stock-api/proto/api/v1/api.proto', 'utf8'),
  ).toContain('syntax = "proto3";');
  const changes = tree.listChanges();
  await contract(tree, { name: 'stock-api' });
  expect(tree.listChanges()).toEqual(changes);
});

it('rejects an image inside a peer project before scaffolding', async () => {
  const tree = createTreeWithEmptyWorkspace();
  addProjectConfiguration(tree, 'peer', { root: 'peer' });
  updateNxJson(tree, {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/protobuf',
        options: { bundleDirectory: 'peer/bundles' },
      },
    ],
  });
  const before = tree.listChanges();
  await expect(contract(tree, { name: 'stock-api' })).rejects.toThrow(
    /output .* overlaps project root "peer"/,
  );
  expect(tree.listChanges()).toEqual(before);
});
