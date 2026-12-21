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

it.each(['project.json', 'package.json'])(
  'rejects an existing command at the configured lint target before adopting %s',
  async (manifest) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'nx.json', {
      plugins: [
        {
          plugin: '@hao-nx-toolkit/asyncapi',
          options: { lintTargetName: 'verify-events' },
        },
      ],
    });
    const config = { targets: { 'verify-events': { command: 'echo keep' } } };
    writeJson(
      tree,
      'legacy/' + manifest,
      manifest === 'project.json'
        ? { name: 'legacy', ...config }
        : { name: 'legacy', nx: config },
    );
    tree.write('legacy/asyncapi.yaml', 'asyncapi: 3.0.0');
    const before = tree.listChanges();
    await expect(
      adopt(tree, { project: 'legacy', entry: 'asyncapi.yaml' }),
    ).rejects.toThrow(
      /target "verify-events" already has a different executor/,
    );
    expect(tree.listChanges()).toEqual(before);
  },
);

it('rejects a package script with an Nx cache override before adoption', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'legacy/package.json', {
    name: 'legacy',
    scripts: { lint: 'echo retained' },
    nx: { targets: { lint: { cache: true } } },
  });
  tree.write('legacy/asyncapi.yaml', 'asyncapi: 3.0.0');
  const before = tree.listChanges();
  await expect(
    adopt(tree, { project: 'legacy', entry: 'asyncapi.yaml' }),
  ).rejects.toThrow(/target "lint" collides with a package script/);
  expect(tree.listChanges()).toEqual(before);
});

it('rejects a destructive executor target default before adopting a project', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', {
    plugins: ['@hao-nx-toolkit/asyncapi'],
    targetDefaults: {
      '@hao-nx-toolkit/asyncapi:bundle': {
        inputs: ['{projectRoot}/project.json'],
      },
    },
  });
  writeJson(tree, 'legacy/project.json', { name: 'legacy' });
  tree.write(
    'legacy/asyncapi.yaml',
    'asyncapi: 3.0.0\ninfo: { title: Legacy, version: 1.0.0 }\nchannels: {}\n',
  );
  const before = tree.listChanges();
  await expect(
    adopt(tree, { project: 'legacy', entry: 'asyncapi.yaml' }),
  ).rejects.toThrow(/targetDefaults.*must retain the inferred AsyncAPI inputs/);
  expect(tree.listChanges()).toEqual(before);
});

it.each([
  [{ dependsOn: [] }, /event-bundle must depend on shipping_contract:lint/],
  [
    { outputs: [] },
    /event-bundle must retain the exact inferred AsyncAPI bundle file/,
  ],
])(
  'rejects a destructive filtered bundle default before editing package metadata (%j)',
  async (override, error) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'nx.json', {
      plugins: [
        {
          plugin: '@hao-nx-toolkit/asyncapi',
          options: { bundleTargetName: 'event-bundle' },
        },
      ],
      targetDefaults: {
        'event-bundle': [
          { filter: { projects: ['name:shipping'] }, ...override },
        ],
      },
    });
    writeJson(tree, 'legacy/package.json', {
      name: 'shipping_contract',
      nx: {},
    });
    tree.write(
      'legacy/asyncapi.yaml',
      'asyncapi: 3.0.0\ninfo: { title: Legacy, version: 1.0.0 }\nchannels: {}\n',
    );
    const before = tree.listChanges();
    await expect(
      adopt(tree, { project: 'shipping_contract', entry: 'asyncapi.yaml' }),
    ).rejects.toThrow(error);
    expect(tree.listChanges()).toEqual(before);
  },
);

it('preflights defaults filtered by the tags assigned to an unmanaged directory', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', {
    plugins: ['@hao-nx-toolkit/asyncapi'],
    targetDefaults: {
      bundle: [{ filter: { projects: ['tag:role:production'] }, inputs: [] }],
    },
  });
  tree.write(
    'legacy/asyncapi.yaml',
    'asyncapi: 3.0.0\ninfo: { title: Legacy, version: 1.0.0 }\nchannels: {}\n',
  );
  const before = tree.listChanges();
  await expect(
    adopt(tree, {
      name: 'legacy',
      directory: 'legacy',
      entry: 'asyncapi.yaml',
      tags: 'role:production',
    }),
  ).rejects.toThrow(/must retain the inferred AsyncAPI inputs/);
  expect(tree.listChanges()).toEqual(before);
});

it.each(['tag:*', 'directory:*', 'name:*'])(
  'preflights the typed wildcard %s for an untagged nested project',
  async (selector) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'nx.json', {
      plugins: ['@hao-nx-toolkit/asyncapi'],
      targetDefaults: {
        bundle: [{ filter: { projects: [selector] }, inputs: [] }],
      },
    });
    writeJson(tree, 'legacy/nested/project.json', { name: '@org/legacy' });
    tree.write('legacy/nested/asyncapi.yaml', 'asyncapi: 3.0.0');
    const before = tree.listChanges();
    await expect(
      adopt(tree, { project: '@org/legacy', entry: 'asyncapi.yaml' }),
    ).rejects.toThrow(/must retain the inferred AsyncAPI inputs/);
    expect(tree.listChanges()).toEqual(before);
  },
);

it('matches an Nx non-glob name token containing a dot before writing', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'native/project.json', { name: 'native' });
  tree.write('native/events.yaml', 'asyncapi: 3.0.0');
  writeJson(tree, 'nx.json', {
    plugins: ['@hao-nx-toolkit/asyncapi'],
    targetDefaults: {
      bundle: [{ filter: { projects: ['name:nat.ve'] }, inputs: [] }],
    },
  });
  const before = tree.listChanges();
  await expect(
    adopt(tree, { project: 'native', entry: 'events.yaml' }),
  ).rejects.toThrow(/must retain the inferred AsyncAPI inputs/);
  expect(tree.listChanges()).toEqual(before);
});

it.each([
  [{ private: true }, 'tag:npm:private'],
  [{}, 'tag:npm:public'],
  [{ keywords: ['events'] }, 'tag:npm:events'],
])('checks Nx package tags before adopting %j', async (fields, selector) => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'package.json', {
    name: 'workspace',
    workspaces: ['packages/*'],
  });
  writeJson(tree, 'packages/native/package.json', {
    name: 'native',
    nx: {},
    ...fields,
  });
  tree.write('packages/native/events.yaml', 'asyncapi: 3.0.0');
  writeJson(tree, 'nx.json', {
    plugins: ['@hao-nx-toolkit/asyncapi'],
    targetDefaults: {
      bundle: [{ filter: { projects: [selector] }, inputs: [] }],
    },
  });
  const before = tree.listChanges();
  await expect(
    adopt(tree, { project: 'native', entry: 'events.yaml' }),
  ).rejects.toThrow(/must retain the inferred AsyncAPI inputs/);
  expect(tree.listChanges()).toEqual(before);
});

it.each(['directory:*/native', '*/native', 'tag:scope/*'])(
  'rejects unsafe bundle defaults selected by %s before adopting',
  async (selector) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'nx.json', {
      plugins: ['@hao-nx-toolkit/asyncapi'],
      targetDefaults: {
        'bun*': [{ filter: { projects: [selector] }, inputs: [] }],
      },
    });
    writeJson(tree, '.contracts/native/project.json', {
      name: 'native',
      tags: ['scope/.private'],
    });
    tree.write(
      '.contracts/native/events.yaml',
      'asyncapi: 3.0.0\nchannels:\n  received:\n    $ref: ./missing.yaml\n',
    );

    const before = tree.listChanges();
    await expect(
      adopt(tree, { project: 'native', entry: 'events.yaml' }),
    ).rejects.toThrow(/must retain the inferred AsyncAPI inputs/);
    expect(tree.listChanges()).toEqual(before);
  },
);

it.each([
  [
    'selected additive default',
    'bun*',
    ['directory:*/native'],
    ['...', '{projectRoot}/extra.txt'],
  ],
  ['excluded unsafe default', 'bun*', ['!directory:*/native'], []],
  ['unsafe default under a non-glob key', 'b?ndle', ['*'], []],
])(
  'continues adoption validation with a %s',
  async (_, key, projects, inputs) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'nx.json', {
      plugins: ['@hao-nx-toolkit/asyncapi'],
      targetDefaults: { [key]: [{ filter: { projects }, inputs }] },
    });
    writeJson(tree, '.contracts/native/project.json', { name: 'native' });
    tree.write(
      '.contracts/native/events.yaml',
      'asyncapi: 3.0.0\nchannels:\n  received:\n    $ref: ./missing.yaml\n',
    );
    const before = tree.listChanges();
    await expect(
      adopt(tree, { project: 'native', entry: 'events.yaml' }),
    ).rejects.toThrow(/Missing AsyncAPI document.*missing\.yaml/);
    expect(tree.listChanges()).toEqual(before);
  },
);
