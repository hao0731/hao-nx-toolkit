import { writeJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import adopt from './adopt';

it('rejects a legacy or multi-module workspace before modifying the project', async () => {
  for (const [source, diagnostic] of [
    ['version: v1\n', /Buf v2/],
    [
      'version: v2\nmodules:\n  - path: proto\n  - path: legacy\n',
      /one module/,
    ],
  ] as const) {
    const tree = createTreeWithEmptyWorkspace();
    tree.write('specs/buf.yaml', source);
    const changes = tree.listChanges();
    await expect(
      adopt(tree, { name: 'specs', directory: 'specs' }),
    ).rejects.toThrow(diagnostic);
    expect(tree.listChanges()).toEqual(changes);
  }
});

it.each(['project.json', 'package.json'])(
  'rejects an existing target before adopting %s',
  async (manifest) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'nx.json', {
      plugins: [
        {
          plugin: '@hao-nx-toolkit/protobuf',
          options: { lintTargetName: 'proto-lint' },
        },
      ],
    });
    tree.write('specs/buf.yaml', 'version: v2\n');
    const definition = {
      name: 'specs',
      targets: { 'proto-lint': { command: 'echo existing' } },
    };
    writeJson(
      tree,
      'specs/' + manifest,
      manifest === 'project.json'
        ? definition
        : { name: 'specs', nx: definition },
    );
    const changes = tree.listChanges();
    await expect(
      adopt(tree, { name: 'specs', directory: 'specs' }),
    ).rejects.toThrow(/rename Protobuf target "proto-lint"/);
    expect(tree.listChanges()).toEqual(changes);
  },
);

it('rejects a package script with a cache-only target before adopting', async () => {
  const tree = createTreeWithEmptyWorkspace();
  tree.write('specs/buf.yaml', 'version: v2\n');
  writeJson(tree, 'specs/package.json', {
    name: 'specs',
    scripts: { lint: 'echo existing' },
    nx: { targets: { lint: { cache: true } } },
  });
  const changes = tree.listChanges();
  await expect(
    adopt(tree, { name: 'specs', directory: 'specs' }),
  ).rejects.toThrow(/rename Protobuf target "lint"/);
  expect(tree.listChanges()).toEqual(changes);
});

it('refuses to adopt a bundle whose authored inputs discard Protobuf cache inputs', async () => {
  const tree = createTreeWithEmptyWorkspace();
  tree.write('specs/buf.yaml', 'version: v2\n');
  writeJson(tree, 'specs/project.json', {
    name: 'specs',
    targets: { bundle: { inputs: ['{projectRoot}/buf.yaml'] } },
  });
  const changes = tree.listChanges();
  await expect(
    adopt(tree, { name: 'specs', directory: 'specs' }),
  ).rejects.toThrow(/bundle.*retain.*inputs/i);
  expect(tree.listChanges()).toEqual(changes);
});

it('rejects selected executor defaults before touching the native project', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', {
    plugins: ['@hao-nx-toolkit/protobuf'],
    targetDefaults: {
      '@hao-nx-toolkit/protobuf:bundle': { inputs: ['{projectRoot}/buf.yaml'] },
      bundle: { inputs: ['...'] },
    },
  });
  tree.write('specs/buf.yaml', 'version: v2\n');
  writeJson(tree, 'specs/project.json', { name: 'specs' });

  const changes = tree.listChanges();
  await expect(adopt(tree, { project: 'specs' })).rejects.toThrow(
    /bundle.*retain.*inputs/i,
  );
  expect(tree.listChanges()).toEqual(changes);
});

it('rejects executor defaults selected by the inferred npm private tag before updating package.json', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'package.json', { private: true, workspaces: ['specs'] });
  writeJson(tree, 'nx.json', {
    plugins: ['@hao-nx-toolkit/protobuf'],
    targetDefaults: {
      '@hao-nx-toolkit/protobuf:bundle': [
        {
          filter: { projects: ['tag:npm:private'] },
          inputs: ['{projectRoot}/buf.yaml'],
        },
      ],
    },
  });
  tree.write('specs/buf.yaml', 'version: v2\n');
  writeJson(tree, 'specs/package.json', { name: 'specs', private: true });

  const changes = tree.listChanges();
  await expect(adopt(tree, { project: 'specs' })).rejects.toThrow(
    /bundle.*retain.*inputs/i,
  );
  expect(tree.listChanges()).toEqual(changes);
});

it('still rejects unsafe defaults when Nx name and tag exclusions do not match', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', {
    plugins: ['@hao-nx-toolkit/protobuf'],
    targetDefaults: {
      bundle: [
        {
          filter: { projects: ['*', '!name:sh?pping', '!tag:team:sh?pping'] },
          inputs: ['{projectRoot}/buf.yaml'],
        },
      ],
    },
  });
  tree.write('specs/buf.yaml', 'version: v2\n');
  writeJson(tree, 'specs/project.json', {
    name: 'shipping',
    tags: ['team:shipping'],
  });

  const changes = tree.listChanges();
  await expect(adopt(tree, { project: 'shipping' })).rejects.toThrow(
    /bundle.*retain.*inputs/i,
  );
  expect(tree.listChanges()).toEqual(changes);
});

it('rejects an object fileset exclusion before adopting', async () => {
  const tree = createTreeWithEmptyWorkspace();
  tree.write('specs/buf.yaml', 'version: v2\n');
  writeJson(tree, 'specs/package.json', {
    name: 'specs',
    nx: {
      targets: {
        bundle: { inputs: ['...', { fileset: '!{projectRoot}/proto/**' }] },
      },
    },
  });
  const changes = tree.listChanges();
  await expect(adopt(tree, { project: 'specs' })).rejects.toThrow(
    /bundle.*retain.*inputs/i,
  );
  expect(tree.listChanges()).toEqual(changes);
});

it('rejects defaults selected by a project name token before updating package.json', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', {
    plugins: ['@hao-nx-toolkit/protobuf'],
    targetDefaults: {
      bundle: [
        {
          filter: { projects: ['name:shipping'] },
          inputs: ['{projectRoot}/buf.yaml'],
        },
      ],
    },
  });
  tree.write('specs/buf.yaml', 'version: v2\n');
  writeJson(tree, 'specs/package.json', { name: 'shipping_contract' });

  const changes = tree.listChanges();
  await expect(
    adopt(tree, { name: 'shipping_contract', directory: 'specs' }),
  ).rejects.toThrow(/bundle.*retain.*inputs/i);
  expect(tree.listChanges()).toEqual(changes);
});

it('rejects a continuous bundle default before adopting', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', {
    targetDefaults: {
      bundle: { continuous: true, cache: false },
    },
  });
  tree.write('specs/buf.yaml', 'version: v2\n');
  const before = tree.listChanges();
  await expect(
    adopt(tree, { name: 'specs', directory: 'specs' }),
  ).rejects.toThrow(/specs:bundle.*non-continuous/);
  expect(tree.listChanges()).toEqual(before);
});

it.each(['directory:*/native', '*/native', 'tag:scope/*'])(
  'rejects unsafe bundle defaults selected by %s before adopting',
  async (selector) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'nx.json', {
      plugins: ['@hao-nx-toolkit/protobuf'],
      targetDefaults: {
        'bun*': [
          {
            filter: { projects: [selector] },
            inputs: ['{projectRoot}/buf.yaml'],
          },
        ],
      },
    });
    writeJson(tree, '.contracts/native/project.json', {
      name: 'native',
      tags: ['scope/.private'],
    });
    tree.write(
      '.contracts/native/buf.yaml',
      'version: v2\ndeps: [buf.build/googleapis/googleapis]\n',
    );

    const before = tree.listChanges();
    await expect(adopt(tree, { project: 'native' })).rejects.toThrow(
      /bundle.*retain.*inputs/i,
    );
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
      plugins: ['@hao-nx-toolkit/protobuf'],
      targetDefaults: { [key]: [{ filter: { projects }, inputs }] },
    });
    writeJson(tree, '.contracts/native/project.json', { name: 'native' });
    tree.write(
      '.contracts/native/buf.yaml',
      'version: v2\ndeps: [buf.build/googleapis/googleapis]\n',
    );
    const before = tree.listChanges();
    await expect(adopt(tree, { project: 'native' })).rejects.toThrow(
      /Missing .*buf\.lock/,
    );
    expect(tree.listChanges()).toEqual(before);
  },
);

it('preflights an unsafe default for a hidden project included in the plugin scope', async () => {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/protobuf',
        include: ['**/project.json', '!**/archive/**', '**/archive/current/**'],
        exclude: ['**/archive/**', '!**/archive/current/**'],
      },
    ],
    targetDefaults: { bundle: { inputs: ['{projectRoot}/buf.yaml'] } },
  });
  const directory = '.contracts/archive/current';
  writeJson(tree, directory + '/project.json', { name: 'current' });
  tree.write(
    directory + '/buf.yaml',
    'version: v2\ndeps: [buf.build/googleapis/googleapis]\n',
  );

  const before = tree.listChanges();
  await expect(adopt(tree, { project: 'current' })).rejects.toThrow(
    /bundle.*retain.*inputs/i,
  );
  expect(tree.listChanges()).toEqual(before);
});
