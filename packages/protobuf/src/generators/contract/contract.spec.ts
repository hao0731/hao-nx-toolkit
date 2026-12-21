import {
  addProjectConfiguration,
  readProjectConfiguration,
  updateNxJson,
} from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import contract from './contract';
import codegen from '../codegen/codegen';

it('creates a standalone proto3 contract in its protocol directory', async () => {
  const tree = createTreeWithEmptyWorkspace();
  await contract(tree, { name: 'stock-api' });
  expect(tree.read('contracts/protobuf/stock-api/buf.yaml', 'utf8')).toContain(
    'version: v2',
  );
  expect(readProjectConfiguration(tree, 'stock-api')).not.toHaveProperty(
    'tags',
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

it('rejects a reserved segment derived from the contract name before writing', async () => {
  const tree = createTreeWithEmptyWorkspace();
  const before = tree.listChanges();
  await expect(
    contract(tree, { name: 'node_modules', directory: 'contracts/normal' }),
  ).rejects.toThrow(/outside reserved directories/);
  expect(tree.listChanges()).toEqual(before);
});

it('rejects a contract inside the output of a generated project on the same Tree', async () => {
  const tree = createTreeWithEmptyWorkspace();
  updateNxJson(tree, { plugins: ['@hao-nx-toolkit/protobuf'] });
  await contract(tree, { name: 'inventory' });
  codegen(tree, {
    name: 'inventory-go',
    contract: 'inventory',
    preset: 'go-grpc',
    directory: 'libs/Inventory Stubs',
  });
  const before = tree.listChanges();
  await expect(
    contract(tree, {
      name: 'future',
      directory: 'libs/Inventory Stubs/generated/new-child',
    }),
  ).rejects.toThrow(/overlaps output "libs\/Inventory Stubs\/generated"/);
  expect(tree.listChanges()).toEqual(before);
  await contract(tree, {
    name: 'future',
    directory: 'libs/Inventory Stubs/neighbor',
  });
  expect(readProjectConfiguration(tree, 'future').root).toBe(
    'libs/Inventory Stubs/neighbor',
  );
});

it.each([
  ['openapi-go', '{workspaceRoot}/lib/api[[]v1[]]/**/*'],
  ['openapi-go', '{projectRoot}/api[[]v1[]]/**/*'],
  ['asyncapi', '{workspaceRoot}/lib/api[[]v1[]]/**/*'],
])('protects a %s output declared as %s', async (plugin, output) => {
  const tree = createTreeWithEmptyWorkspace();
  addProjectConfiguration(tree, 'owner', {
    root: 'lib',
    targets: {
      codegen: {
        executor: '@hao-nx-toolkit/' + plugin + ':codegen',
        outputs: [output],
      },
    },
  });
  const before = tree.listChanges();
  await expect(
    contract(tree, { name: 'child', directory: 'lib/api[v1]/child' }),
  ).rejects.toThrow(/overlaps output "lib\/api\[v1\]"/);
  expect(tree.listChanges()).toEqual(before);
  await contract(tree, { name: 'sibling', directory: 'lib/api-v1/sibling' });
  expect(readProjectConfiguration(tree, 'sibling').root).toBe(
    'lib/api-v1/sibling',
  );
});

it('preserves package output ownership when a composed Tree adds project target metadata', async () => {
  const tree = createTreeWithEmptyWorkspace();
  tree.write(
    'lib/package.json',
    JSON.stringify({
      name: 'peer',
      nx: {
        targets: {
          models: {
            executor: '@hao-nx-toolkit/asyncapi:codegen',
            outputs: ['{projectRoot}/generated'],
          },
        },
      },
    }),
  );
  addProjectConfiguration(tree, 'peer', {
    root: 'lib',
    targets: { models: { metadata: { description: 'Events' } } },
  });
  const before = tree.listChanges();
  await expect(
    contract(tree, { name: 'child', directory: 'lib/generated/child' }),
  ).rejects.toThrow(/overlaps output "lib\/generated"/);
  expect(tree.listChanges()).toEqual(before);
});
