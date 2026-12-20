import { readProjectConfiguration } from '@nx/devkit';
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
