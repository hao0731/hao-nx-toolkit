import {
  addProjectConfiguration,
  createProjectGraphAsync,
  readProjectConfiguration,
  updateNxJson,
  type ProjectGraph,
} from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import connect from './connect';

vi.mock('@nx/devkit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nx/devkit')>()),
  createProjectGraphAsync: vi.fn(),
}));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'protobuf-connect-'));
  const tree = createTreeWithEmptyWorkspace();
  Object.defineProperty(tree, 'root', { value: root });
  updateNxJson(tree, {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/protobuf',
        include: ['stubs/package.json'],
        options: { runtime: { type: 'docker', image: 'toolchain:1' } },
      },
    ],
  });

  const generated = {
    name: 'stubs',
    root: 'stubs',
    metadata: { protobufCodegen: true },
    targets: {
      generate: { executor: '@hao-nx-toolkit/protobuf:codegen' },
    },
  };
  const consumer = {
    name: 'api',
    root: 'apps/api',
    targets: { build: { command: 'node --version' } },
  };
  addProjectConfiguration(tree, 'api', consumer);
  const graph: ProjectGraph = {
    nodes: {
      stubs: { name: 'stubs', type: 'lib', data: generated },
      api: { name: 'api', type: 'app', data: consumer },
    },
    dependencies: { stubs: [], api: [] },
  };
  vi.mocked(createProjectGraphAsync).mockResolvedValue(graph);
  mkdirSync(join(root, 'stubs'));
  writeFileSync(join(root, 'stubs/package.json'), '{"name":"stubs"}');
  writeFileSync(
    join(root, 'stubs/buf.gen.yaml'),
    [
      'version: v2',
      'plugins:',
      '  - local: ../usr/local/bin/protoc-gen-grpc-java',
      '    out: generated',
    ].join('\n'),
  );
  const manifest = {
    contract: 'inventory',
    config: 'buf.gen.yaml',
    generatedMode: 'committed',
    outputDirectory: 'generated',
  };
  writeFileSync(
    join(root, 'stubs/protobuf.codegen.json'),
    JSON.stringify(manifest),
  );
  return { root, tree, manifest };
}

it('connects a consumer to stubs that inherit Docker from their package registration', async () => {
  const { root, tree } = fixture();
  try {
    await connect(tree, {
      consumer: 'api',
      generated: 'stubs',
      targets: 'build',
    });

    expect(readProjectConfiguration(tree, 'api')).toMatchObject({
      implicitDependencies: ['stubs'],
      targets: {
        build: {
          command: 'node --version',
          dependsOn: [
            '...',
            { projects: ['stubs'], target: 'generate', params: 'ignore' },
          ],
          inputs: [
            'default',
            '^default',
            { dependentTasksOutputFiles: 'stubs/generated/**/*' },
          ],
        },
      },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('connects stubs using a project local override and its working directory', async () => {
  const { root, tree, manifest } = fixture();
  try {
    mkdirSync(join(root, 'tools'));
    writeFileSync(
      join(root, 'stubs/protobuf.codegen.json'),
      JSON.stringify({
        ...manifest,
        runtime: { type: 'local' },
        workingDirectory: 'tools',
      }),
    );

    await connect(tree, {
      consumer: 'api',
      generated: 'stubs',
      targets: 'build',
    });

    expect(
      readProjectConfiguration(tree, 'api').targets?.build.dependsOn,
    ).toContainEqual({
      projects: ['stubs'],
      target: 'generate',
      params: 'ignore',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
