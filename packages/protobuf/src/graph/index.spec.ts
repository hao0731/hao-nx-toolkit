import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  resolveProtobufContract,
  createBundleDependency,
  createBundleInput,
} from '../devkit';
import { createDependencies, createNodesV2 } from '../index';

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
    const marker = { file: 'gen/protobuf.codegen.json', hash: 'manifest' };
    const context = {
      workspaceRoot,
      nxJsonConfiguration: {},
      projects: {
        api: {
          name: 'api',
          root: 'api',
          metadata: { protobuf: { config: 'buf.yaml' } },
        },
        stubs: { name: 'stubs', root: 'gen' },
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
