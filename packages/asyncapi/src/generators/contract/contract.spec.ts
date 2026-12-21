import { readJson, writeJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { expect, it } from 'vitest';
import contract from './contract';

it('adds AsyncAPI metadata at the default contract location', async () => {
  const tree = createTreeWithEmptyWorkspace();
  await contract(tree, { name: 'shipping-events' });
  const project = 'contracts/asyncapi/shipping-events/project.json';
  expect(tree.exists(project)).toBe(true);
  expect(readJson(tree, project)).not.toHaveProperty('tags');
  expect(readJson(tree, project).metadata.asyncapi).toEqual({
    entry: 'asyncapi.yaml',
    ruleset: '.spectral.yaml',
  });
});

it('preserves user-defined tag taxonomies without adding classifications', async () => {
  const tree = createTreeWithEmptyWorkspace();
  await contract(tree, {
    name: 'orders',
    tags: 'scope:shop, role:api, scope:shop, lang:java, ',
  });
  expect(readJson(tree, 'contracts/asyncapi/orders/project.json').tags).toEqual(
    ['scope:shop', 'role:api', 'lang:java'],
  );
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

it.each([
  [true, 'images', 'images'],
  [false, 'images', 'images'],
  [true, '!images', './{!}images'],
  [false, '!images', './{!}images'],
])(
  'rejects a contract root containing a foreign bundle (registered: %s, directory: %s)',
  async (registered, directory, declaration) => {
    const tree = createTreeWithEmptyWorkspace();
    if (registered)
      writeJson(tree, 'nx.json', { plugins: ['@hao-nx-toolkit/asyncapi'] });
    writeJson(tree, 'native/project.json', {
      name: 'native',
      targets: {
        image: {
          executor: '@hao-nx-toolkit/protobuf:bundle',
          outputs: ['{workspaceRoot}/' + declaration + '/native/schema.binpb'],
        },
      },
    });
    const before = tree.listChanges();
    await expect(
      contract(tree, { name: 'events', directory: directory + '/native' }),
    ).rejects.toThrow(/images\/native.*overlaps/);
    expect(tree.listChanges()).toEqual(before);
  },
);

it('rejects a contract root inside an existing AsyncAPI generation directory', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', { plugins: ['@hao-nx-toolkit/asyncapi'] });
  writeJson(tree, 'models/project.json', { name: 'models' });
  writeJson(tree, 'models/asyncapi.codegen.json', {
    contract: 'events',
    mode: 'models',
    language: 'go',
    package: 'events',
    outputDirectory: 'generated',
  });
  const before = tree.listChanges();
  await expect(
    contract(tree, {
      name: 'other-events',
      directory: 'models/generated/nested',
    }),
  ).rejects.toThrow(/models\/generated\/nested.*overlaps.*models\/generated/);
  expect(tree.listChanges()).toEqual(before);
});

it.each(['node_modules', '@acme/Node_Modules'])(
  'rejects a reserved segment in the bundle derived from %s',
  async (name) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'nx.json', { plugins: ['@hao-nx-toolkit/asyncapi'] });
    const before = tree.listChanges();
    await expect(
      contract(tree, { name, directory: 'contracts/events' }),
    ).rejects.toThrow(/bundle output .* outside reserved directories/);
    expect(tree.listChanges()).toEqual(before);
  },
);

it.each([
  '{workspaceRoot}/legacy/sdk[[]v2[]]/**/*',
  '{projectRoot}/sdk[[]v2[]]/**/*',
])(
  'protects the literal OpenAPI Go directory declared by %s',
  async (output) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'legacy/project.json', {
      name: 'legacy',
      targets: {
        codegen: {
          executor: '@hao-nx-toolkit/openapi-go:codegen',
          outputs: [output],
        },
      },
    });
    const before = tree.listChanges();
    await expect(
      contract(tree, { name: 'events', directory: 'legacy/sdk[v2]/events' }),
    ).rejects.toThrow(/overlaps output "legacy\/sdk\[v2\]"/);
    expect(tree.listChanges()).toEqual(before);
    await contract(tree, { name: 'events', directory: 'legacy/events' });
    expect(tree.exists('legacy/events/project.json')).toBe(true);
  },
);

it('rejects creating a native contract alongside an orphan codegen manifest', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'contracts/asyncapi/events/asyncapi.codegen.json', {
    contract: 'upstream',
    mode: 'models',
  });
  const before = tree.listChanges();
  await expect(contract(tree, { name: 'events' })).rejects.toThrow(
    /manifest|in use/,
  );
  expect(tree.listChanges()).toEqual(before);
});

it('rejects creating a contract where an unmanaged package script claims its lint target', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', { plugins: ['@hao-nx-toolkit/asyncapi'] });
  writeJson(tree, 'legacy/events/package.json', {
    name: 'events',
    scripts: { lint: 'echo existing' },
  });
  const before = tree.listChanges();

  await expect(
    contract(tree, { name: 'events', directory: 'legacy/events' }),
  ).rejects.toThrow(/lint.*collides with a package script/);
  expect(tree.listChanges()).toEqual(before);
});
