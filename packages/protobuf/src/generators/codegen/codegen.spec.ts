import { addProjectConfiguration, updateNxJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { parse } from 'yaml';
import codegen from './codegen';

function workspace() {
  const tree = createTreeWithEmptyWorkspace();
  addProjectConfiguration(tree, 'status', {
    root: 'contracts/status',
    metadata: { protobuf: { config: 'buf.yaml' } },
  });
  return tree;
}

it('scaffolds separate Java message and gRPC sources', () => {
  const tree = workspace();
  codegen(tree, { name: 'java', contract: 'status', preset: 'java-grpc' });
  expect(
    parse(tree.read('libs/generated/protobuf/java/project.json', 'utf8') ?? ''),
  ).not.toHaveProperty('tags');
  codegen(tree, {
    name: 'custom-go',
    contract: 'status',
    preset: 'go-grpc',
    tags: 'team:shop, lang:go, team:shop',
  });
  expect(
    parse(
      tree.read('libs/generated/protobuf/custom-go/project.json', 'utf8') ?? '',
    ).tags,
  ).toEqual(['team:shop', 'lang:go']);
  const template = tree.read(
    'libs/generated/protobuf/java/buf.gen.yaml',
    'utf8',
  );
  expect(parse(template ?? '')).toEqual({
    version: 'v2',
    plugins: [
      { protoc_builtin: 'java', out: 'generated/messages' },
      { local: 'protoc-gen-grpc-java', out: 'generated/grpc' },
    ],
  });
});

it('scaffolds a custom project from a workspace-local Buf v2 template', () => {
  const tree = workspace();
  const template =
    'version: v2\nclean: true\nplugins:\n  - local: [node, /opt/tools/generate.cjs]\n    out: generated/custom\n';
  tree.write('custom.yaml', template);
  codegen(tree, {
    name: 'custom',
    contract: 'status',
    preset: 'custom',
    template: 'custom.yaml',
  });
  expect(tree.read('libs/generated/protobuf/custom/buf.gen.yaml', 'utf8')).toBe(
    template,
  );
});

it.each([
  [
    'version: v2\ninputs: [{ directory: . }]\nplugins: [{local: node, out: generated}]',
    /no inputs override/,
  ],
  [
    'version: v2\nplugins: [{remote: buf.build/company/plugin, out: generated}]',
    /requires local tools/,
  ],
  [
    'version: v2\nplugins: [{local: node, out: ../contracts/status}]',
    /relative path inside the workspace/,
  ],
  [
    'version: v2\nclean: true\nplugins: [{local: node, out: "generated/.. /manual"}]',
    /invalid plugin output/i,
  ],
  [
    'version: v2\nplugins: [{protoc_builtin: java, protoc_path: [protoc, "--descriptor_set_out=manual.binpb"], out: generated}]',
    /unsupported protoc_path argument/,
  ],
])(
  'refuses an unsafe custom template without changing the tree',
  (template, diagnostic) => {
    const tree = workspace();
    tree.write('custom.yaml', template);
    const before = tree.listChanges();
    expect(() =>
      codegen(tree, {
        name: 'custom',
        contract: 'status',
        preset: 'custom',
        template: 'custom.yaml',
      }),
    ).toThrow(diagnostic);
    expect(tree.listChanges()).toEqual(before);
  },
);

it('rejects a cacheable drift default before scaffolding a committed project', () => {
  const tree = workspace();
  updateNxJson(tree, {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/protobuf',
        options: { checkGeneratedTargetName: 'proto-drift' },
      },
    ],
    targetDefaults: { 'proto-drift': { cache: true } },
  });
  const before = tree.listChanges();
  expect(() =>
    codegen(tree, { name: 'stubs', contract: 'status', preset: 'go-grpc' }),
  ).toThrow(/stubs:proto-drift.*uncached/);
  expect(tree.listChanges()).toEqual(before);
  codegen(tree, {
    name: 'stubs',
    contract: 'status',
    preset: 'go-grpc',
    generatedMode: 'ephemeral',
  });
  expect(
    tree.exists('libs/generated/protobuf/stubs/protobuf.codegen.json'),
  ).toBe(true);
});

it('rejects codegen defaults that discard mandatory inputs before writing', () => {
  const tree = workspace();
  updateNxJson(tree, {
    targetDefaults: {
      '@hao-nx-toolkit/protobuf:codegen': {
        inputs: ['{projectRoot}/protobuf.codegen.json'],
      },
    },
  });
  const before = tree.listChanges();
  expect(() =>
    codegen(tree, {
      name: 'stubs',
      contract: 'status',
      preset: 'go-grpc',
      generatedMode: 'ephemeral',
    }),
  ).toThrow(/stubs:codegen.*retain/);
  expect(tree.listChanges()).toEqual(before);
});

it('rejects a continuous codegen default before writing', () => {
  const tree = workspace();
  updateNxJson(tree, {
    targetDefaults: {
      codegen: { continuous: true, cache: false },
    },
  });
  const before = tree.listChanges();
  expect(() =>
    codegen(tree, { name: 'stubs', contract: 'status', preset: 'go-grpc' }),
  ).toThrow(/stubs:codegen.*non-continuous/);
  expect(tree.listChanges()).toEqual(before);
});

it.each(['.nx/stubs', 'libs/node_modules/stubs'])(
  'rejects resolved outputs in reserved directory %s before scaffolding',
  (directory) => {
    const tree = workspace();
    const before = tree.listChanges();
    expect(() =>
      codegen(tree, {
        name: 'stubs',
        contract: 'status',
        preset: 'go-grpc',
        directory,
      }),
    ).toThrow(/outside reserved directories/);
    expect(tree.listChanges()).toEqual(before);
  },
);

it('rejects a generated project root that would contain an existing image', () => {
  const tree = workspace();
  updateNxJson(tree, { plugins: ['@hao-nx-toolkit/protobuf'] });
  const before = tree.listChanges();
  expect(() =>
    codegen(tree, {
      name: 'stubs',
      contract: 'status',
      preset: 'go-grpc',
      directory: 'dist/contracts/protobuf/status',
    }),
  ).toThrow(
    /output .* overlaps project root "dist\/contracts\/protobuf\/status"/,
  );
  expect(tree.listChanges()).toEqual(before);
});

it('records the workspace directory for a relative Buf plugin when scaffolding', () => {
  const tree = workspace();
  const template =
    'version: v2\nplugins: [{local: "./bin/plugin", out: generated}]\n';
  tree.write('tools/buf.gen.yaml', template);
  tree.write('tools/bin/plugin', 'fixture');
  codegen(tree, {
    name: 'custom',
    contract: 'status',
    preset: 'custom',
    template: 'tools/buf.gen.yaml',
    workingDirectory: 'tools',
  });
  const root = 'libs/generated/protobuf/custom';
  expect(
    parse(tree.read(root + '/protobuf.codegen.json', 'utf8') ?? ''),
  ).toMatchObject({ workingDirectory: 'tools' });
  expect(tree.read(root + '/buf.gen.yaml', 'utf8')).toBe(template);
});

it.each([
  ['./bin/plugin', undefined, undefined, /requires workingDirectory/],
  ['./bin/plugin', 'missing', undefined, /existing workspace directory/],
  ['./bin/plugin', 'other/.. /tools', undefined, /invalid workingDirectory/],
  [
    'docker',
    undefined,
    { type: 'docker', image: 'fixture:1' },
    /nested Docker/,
  ],
] as const)(
  'refuses an invalid execution setup before scaffolding',
  (plugin, workingDirectory, runtime, message) => {
    const tree = workspace();
    if (runtime)
      updateNxJson(tree, {
        plugins: [{ plugin: '@hao-nx-toolkit/protobuf', options: { runtime } }],
      });
    tree.write(
      'tools/native.yaml',
      'version: v2\nplugins: [{local: "' + plugin + '", out: generated}]\n',
    );
    const before = tree.listChanges();
    expect(() =>
      codegen(tree, {
        name: 'custom',
        contract: 'status',
        preset: 'custom',
        template: 'tools/native.yaml',
        workingDirectory,
      }),
    ).toThrow(message);
    expect(tree.listChanges()).toEqual(before);
  },
);

it('scaffolds a committed Docker build project with an additive Nx prerequisite', async () => {
  const tree = workspace();
  addProjectConfiguration(tree, 'tools', {
    root: 'tools',
    targets: { prepare: { command: 'node prepare.cjs' } },
  });
  const dependsOn = ['...', { projects: ['tools'], target: 'prepare' }];
  updateNxJson(tree, {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/protobuf',
        options: {
          runtime: { type: 'docker', mode: 'build', image: 'fixture:1' },
        },
      },
    ],
    targetDefaults: {
      codegen: { dependsOn },
      'check-generated': { dependsOn },
    },
  });
  await codegen(tree, { name: 'stubs', contract: 'status', preset: 'go-grpc' });
  expect(
    tree.exists('libs/generated/protobuf/stubs/protobuf.codegen.json'),
  ).toBe(true);
});
