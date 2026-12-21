import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  resolveProtobufContract,
  createBundleDependency,
  createBundleInput,
} from '../devkit';
import { createDependencies, createNodesV2 } from '../index';
import { bufCacheIdentity } from '../tools/cache-identity';

it('infers lint and a renamed image task only on the registered contract', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'protobuf-graph-'));
  try {
    for (const directory of ['contracts/api', 'legacy']) {
      mkdirSync(join(workspaceRoot, directory), { recursive: true });
      writeFileSync(
        join(workspaceRoot, directory, 'buf.yaml'),
        'version: v2\n',
      );
    }
    writeFileSync(
      join(workspaceRoot, 'contracts/api/project.json'),
      JSON.stringify({
        name: 'api',
        metadata: { protobuf: { config: 'buf.yaml' } },
      }),
    );
    writeFileSync(
      join(workspaceRoot, 'legacy/project.json'),
      JSON.stringify({ name: 'legacy' }),
    );
    const entries = await createNodesV2[1](
      ['contracts/api/project.json', 'legacy/project.json'],
      {
        lintTargetName: 'proto-lint',
        bundleTargetName: 'proto-image',
        breakingTargetName: 'compatible',
      },
      { workspaceRoot, nxJsonConfiguration: {} },
    );
    expect(entries.map(([file]) => file)).toEqual([
      'contracts/api/project.json',
    ]);
    expect(entries[0][1].projects?.['contracts/api'].targets).toMatchObject({
      'proto-lint': { executor: '@hao-nx-toolkit/protobuf:lint', cache: true },
      'proto-image': {
        executor: '@hao-nx-toolkit/protobuf:bundle',
        dependsOn: ['proto-lint'],
        outputs: ['{workspaceRoot}/dist/contracts/protobuf/api/schema.binpb'],
      },
      format: { cache: false },
      compatible: {
        executor: '@hao-nx-toolkit/protobuf:breaking',
        cache: false,
        dependsOn: ['proto-image'],
      },
    });
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('links the codegen manifest only to an explicitly adopted Protobuf contract', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'protobuf-edges-'));
  try {
    mkdirSync(join(workspaceRoot, 'gen'));
    writeFileSync(
      join(workspaceRoot, 'gen/protobuf.codegen.json'),
      JSON.stringify({
        contract: 'api',
        config: 'buf.gen.yaml',
        outputDirectory: 'generated',
        generatedMode: 'committed',
      }),
    );
    writeFileSync(
      join(workspaceRoot, 'gen/buf.gen.yaml'),
      'version: v2\nplugins: [{local: protoc-gen-go, out: generated}]\n',
    );
    writeFileSync(
      join(workspaceRoot, 'gen/project.json'),
      JSON.stringify({ name: 'stubs' }),
    );
    const [[, inferred]] = await createNodesV2[1](
      ['gen/project.json'],
      {},
      { workspaceRoot, nxJsonConfiguration: {} },
    );
    const marker = { file: 'gen/protobuf.codegen.json', hash: 'manifest' };
    const context = {
      workspaceRoot,
      nxJsonConfiguration: {},
      projects: {
        api: {
          name: 'api',
          root: 'api',
          metadata: { protobuf: { config: 'buf.yaml' } },
          targets: { bundle: { executor: '@hao-nx-toolkit/protobuf:bundle' } },
        },
        stubs: { ...inferred.projects?.gen, name: 'stubs', root: 'gen' },
      },
      externalNodes: {},
      fileMap: { projectFileMap: { stubs: [marker] }, nonProjectFiles: [] },
      filesToProcess: {
        projectFileMap: { stubs: [marker] },
        nonProjectFiles: [],
      },
    };
    expect(await createDependencies({}, context)).toEqual([
      {
        source: 'stubs',
        target: 'api',
        type: 'static',
        sourceFile: marker.file,
      },
    ]);
    // Adding a peer output must invalidate an otherwise valid cwd before Nx
    // schedules any tasks that could replace that directory.
    mkdirSync(join(workspaceRoot, 'other/generated.protobuf-staging'), {
      recursive: true,
    });
    const generatedManifest = {
      contract: 'api',
      config: 'buf.gen.yaml',
      outputDirectory: 'generated',
      generatedMode: 'committed',
    };
    writeFileSync(
      join(workspaceRoot, 'gen/protobuf.codegen.json'),
      JSON.stringify({
        ...generatedManifest,
        workingDirectory: 'other/generated.protobuf-staging',
      }),
    );
    writeFileSync(
      join(workspaceRoot, 'other/protobuf.codegen.json'),
      JSON.stringify(generatedManifest),
    );
    writeFileSync(
      join(workspaceRoot, 'other/project.json'),
      '{"name":"other"}',
    );
    writeFileSync(
      join(workspaceRoot, 'other/buf.gen.yaml'),
      'version: v2\nplugins: [{local: protoc-gen-go, out: generated}]\n',
    );
    const entries = await createNodesV2[1](
      ['gen/project.json', 'other/project.json'],
      {},
      { workspaceRoot, nxJsonConfiguration: {} },
    );
    const affectedProjects = {
      api: context.projects.api,
      stubs: { ...entries[0][1].projects?.gen, name: 'stubs', root: 'gen' },
      other: { ...entries[1][1].projects?.other, name: 'other', root: 'other' },
    };
    const files = {
      projectFileMap: {
        stubs: [marker],
        other: [{ file: 'other/protobuf.codegen.json', hash: 'peer' }],
      },
      nonProjectFiles: [],
    };
    expect(() =>
      createDependencies(
        {},
        {
          ...context,
          projects: affectedProjects,
          fileMap: files,
          filesToProcess: files,
        },
      ),
    ).toThrow(/workingDirectory.*other\/generated\.protobuf-staging/);
    writeFileSync(
      join(workspaceRoot, 'gen/protobuf.codegen.json'),
      JSON.stringify(generatedManifest),
    );

    const drift = context.projects.stubs.targets?.['check-generated'];
    if (!drift) throw new Error('Expected a committed drift target.');
    drift.cache = true;
    expect(() => createDependencies({}, context)).toThrow(
      /stubs:check-generated.*uncached/,
    );
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('uses the configured image output and target when linking a downstream task', () => {
  const data = {
    root: 'contracts/api',
    metadata: { protobuf: { config: 'buf.yaml' }, protobufModule: 'proto' },
    targets: {
      image: {
        executor: '@hao-nx-toolkit/protobuf:bundle',
        options: { outputPath: 'dist/images/api/schema.binpb' },
        outputs: ['{workspaceRoot}/dist/images/api/schema.binpb'],
      },
    },
  };
  const contract = resolveProtobufContract(
    { nodes: { api: { name: 'api', type: 'lib', data } }, dependencies: {} },
    'api',
  );
  expect(contract).toEqual({
    name: 'api',
    protocol: 'protobuf',
    root: 'contracts/api',
    module: 'contracts/api/proto',
    bundle: { target: 'image', output: 'dist/images/api/schema.binpb' },
  });
  expect(createBundleDependency(contract)).toEqual({
    projects: ['api'],
    target: 'image',
    params: 'ignore',
  });
  expect(createBundleInput(contract)).toEqual({
    dependentTasksOutputFiles: '**/schema.binpb',
  });
});

it('rejects an image inside any project root before a cached bundle could restore it', () => {
  const outputPath = 'dist/owned/api/schema.binpb';
  expect(() =>
    createDependencies(
      {},
      {
        workspaceRoot: tmpdir(),
        nxJsonConfiguration: {},
        projects: {
          api: {
            root: 'contracts/api',
            metadata: { protobuf: { config: 'buf.yaml' }, protobufModule: '.' },
            targets: {
              lint: { executor: '@hao-nx-toolkit/protobuf:lint' },
              bundle: {
                executor: '@hao-nx-toolkit/protobuf:bundle',
                options: { outputPath },
                outputs: ['{workspaceRoot}/' + outputPath],
                dependsOn: ['lint'],
              },
            },
          },
          owner: { root: 'dist/owned' },
        },
        externalNodes: {},
        fileMap: { projectFileMap: {}, nonProjectFiles: [] },
        filesToProcess: { projectFileMap: {}, nonProjectFiles: [] },
      },
    ),
  ).toThrow(/output.*overlaps project root/i);
});

it.each([
  [
    'dist/images/api/orders.binpb',
    { cache: false, dependsOn: ['bundle'] },
    /retain the inferred Protobuf image/,
  ],
  [
    'dist/images/api/schema.binpb',
    { cache: true, dependsOn: ['bundle'] },
    /breaking.*uncached/,
  ],
  [
    'dist/images/api/schema.binpb',
    { cache: false, dependsOn: [] },
    /breaking.*depend/,
  ],
])(
  'rejects unsafe image and breaking overrides for %s',
  (outputPath, breaking, diagnostic) => {
    expect(() =>
      createDependencies(
        {},
        {
          workspaceRoot: tmpdir(),
          nxJsonConfiguration: {},
          projects: {
            api: {
              root: 'contracts/api',
              metadata: {
                protobuf: { config: 'buf.yaml' },
                protobufModule: '.',
              },
              targets: {
                lint: { executor: '@hao-nx-toolkit/protobuf:lint' },
                bundle: {
                  executor: '@hao-nx-toolkit/protobuf:bundle',
                  options: { outputPath },
                  outputs: ['{workspaceRoot}/' + outputPath],
                  dependsOn: ['lint'],
                },
                breaking: {
                  executor: '@hao-nx-toolkit/protobuf:breaking',
                  ...breaking,
                },
              },
            },
          },
          externalNodes: {},
          fileMap: { projectFileMap: {}, nonProjectFiles: [] },
          filesToProcess: { projectFileMap: {}, nonProjectFiles: [] },
        },
      ),
    ).toThrow(diagnostic);
  },
);

it('identifies Buf source bytes even when Nx ignores the imported proto', () => {
  const root = mkdtempSync(join(tmpdir(), 'protobuf-cache-'));
  try {
    mkdirSync(join(root, 'contract/proto'), { recursive: true });
    writeFileSync(
      join(root, 'contract/buf.yaml'),
      'version: v2\nmodules: [{path: proto}]\n',
    );
    writeFileSync(join(root, '.nxignore'), '**/detail.proto\n');
    const file = join(root, 'contract/proto/detail.proto');
    writeFileSync(
      file,
      'syntax = "proto3"; message Detail { string value = 1; }',
    );
    const before = bufCacheIdentity(root, 'contract');
    writeFileSync(
      file,
      'syntax = "proto3"; message Detail { int32 value = 1; }',
    );
    expect(bufCacheIdentity(root, 'contract')).not.toBe(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('ignores valid and invalid codegen manifests outside plugin inference', () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'protobuf-excluded-'));
  try {
    const projects = {
      api: { root: 'api', metadata: { protobuf: { config: 'buf.yaml' } } },
      valid: { root: 'valid' },
      invalid: { root: 'invalid' },
    };
    const projectFileMap = {
      valid: [{ file: 'valid/protobuf.codegen.json', hash: 'valid' }],
      invalid: [{ file: 'invalid/protobuf.codegen.json', hash: 'invalid' }],
    };
    for (const [name, contract] of [
      ['valid', 'api'],
      ['invalid', 'missing'],
    ]) {
      mkdirSync(join(workspaceRoot, name));
      writeFileSync(
        join(workspaceRoot, name, 'protobuf.codegen.json'),
        JSON.stringify({ contract }),
      );
    }
    const files = { projectFileMap, nonProjectFiles: [] };
    expect(
      createDependencies(
        {},
        {
          workspaceRoot,
          nxJsonConfiguration: {},
          projects,
          externalNodes: {},
          fileMap: files,
          filesToProcess: files,
        },
      ),
    ).toEqual([]);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('rejects an authored codegen manifest whose resolved output is reserved', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'protobuf-reserved-'));
  const root = '.nx/stubs';
  try {
    mkdirSync(join(workspaceRoot, root), { recursive: true });
    writeFileSync(
      join(workspaceRoot, root, 'project.json'),
      '{"name":"stubs"}',
    );
    writeFileSync(
      join(workspaceRoot, root, 'protobuf.codegen.json'),
      JSON.stringify({
        contract: 'api',
        config: 'buf.gen.yaml',
        outputDirectory: 'generated',
        generatedMode: 'committed',
      }),
    );
    writeFileSync(
      join(workspaceRoot, root, 'buf.gen.yaml'),
      'version: v2\nplugins: [{local: protoc-gen-go, out: generated}]\n',
    );
    await expect(async () =>
      createNodesV2[1](
        [root + '/project.json'],
        {},
        { workspaceRoot, nxJsonConfiguration: {} },
      ),
    ).rejects.toThrow(/outside reserved directories/);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('infers an uncached target for a native executable path with declared workspace inputs', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'protobuf-native-'));
  try {
    mkdirSync(join(workspaceRoot, 'gen'));
    mkdirSync(join(workspaceRoot, 'tool chain'));
    writeFileSync(join(workspaceRoot, 'gen/project.json'), '{"name":"stubs"}');
    writeFileSync(
      join(workspaceRoot, 'gen/protobuf.codegen.json'),
      JSON.stringify({
        contract: 'api',
        config: 'buf.gen.yaml',
        outputDirectory: 'generated',
        generatedMode: 'committed',
        workingDirectory: 'tool chain',
        runtime: { type: 'local' },
        additionalInputs: ['{workspaceRoot}/tool chain/go.mod'],
      }),
    );
    writeFileSync(
      join(workspaceRoot, 'gen/buf.gen.yaml'),
      'version: v2\nplugins: [{local: ["./my tool", "--flag"], out: generated}]\n',
    );
    const [[, result]] = await createNodesV2[1](
      ['gen/project.json'],
      {},
      { workspaceRoot, nxJsonConfiguration: {} },
    );
    expect(result.projects?.gen.targets?.codegen).toMatchObject({
      cache: false,
      inputs: expect.arrayContaining([
        '{projectRoot}/buf.gen.yaml',
        '{workspaceRoot}/tool chain/go.mod',
      ]),
      outputs: ['{workspaceRoot}/gen/generated'],
    });
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('infers an uncached Docker generation target without looking for host tools', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'protobuf-docker-graph-'));
  try {
    mkdirSync(join(workspaceRoot, 'gen'));
    writeFileSync(join(workspaceRoot, 'gen/project.json'), '{"name":"stubs"}');
    writeFileSync(
      join(workspaceRoot, 'gen/protobuf.codegen.json'),
      JSON.stringify({
        contract: 'api',
        config: 'buf.gen.yaml',
        outputDirectory: 'generated',
        generatedMode: 'committed',
      }),
    );
    writeFileSync(
      join(workspaceRoot, 'gen/buf.gen.yaml'),
      'version: v2\nplugins: [{local: protoc-gen-go, out: generated}]\n',
    );
    const [[, result]] = await createNodesV2[1](
      ['gen/project.json'],
      { runtime: { type: 'docker', image: 'missing-fixture:1' } },
      { workspaceRoot, nxJsonConfiguration: {} },
    );
    expect(result.projects?.gen.targets?.codegen).toMatchObject({
      cache: false,
      outputs: ['{workspaceRoot}/gen/generated'],
    });
    expect(result.projects?.gen.targets?.['check-generated']?.cache).toBe(
      false,
    );
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('rejects explicitly nested Docker invocations from self-contained Docker templates', () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'protobuf-nested-docker-'));
  try {
    mkdirSync(join(workspaceRoot, 'gen'));
    writeFileSync(join(workspaceRoot, 'gen/project.json'), '{"name":"stubs"}');
    writeFileSync(
      join(workspaceRoot, 'gen/protobuf.codegen.json'),
      JSON.stringify({
        contract: 'api',
        config: 'buf.gen.yaml',
        outputDirectory: 'generated',
        generatedMode: 'committed',
        runtime: { type: 'docker', image: 'fixture:1' },
      }),
    );
    writeFileSync(
      join(workspaceRoot, 'gen/buf.gen.yaml'),
      'version: v2\nplugins: [{local: [/usr/bin/docker, run, foo], out: generated}]\n',
    );
    expect(() =>
      createNodesV2[1](
        ['gen/project.json'],
        {},
        { workspaceRoot, nxJsonConfiguration: {} },
      ),
    ).toThrow(/nested Docker/i);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
