import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createDependencies, createNodesV2 } from '../index';

it('reports a broken generation template without losing the Protobuf bundle target', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'protobuf-diagnostics-'));
  try {
    for (const root of ['api', 'stubs']) mkdirSync(join(workspaceRoot, root));
    writeFileSync(
      join(workspaceRoot, 'api/project.json'),
      JSON.stringify({
        name: 'api',
        metadata: { protobuf: { config: 'buf.yaml' } },
      }),
    );
    writeFileSync(join(workspaceRoot, 'api/buf.yaml'), 'version: v2');
    writeFileSync(
      join(workspaceRoot, 'stubs/project.json'),
      '{"name":"stubs"}',
    );
    writeFileSync(
      join(workspaceRoot, 'stubs/protobuf.codegen.json'),
      JSON.stringify({
        contract: 'api',
        config: 'buf.gen.yaml',
        outputDirectory: 'generated',
        generatedMode: 'ephemeral',
      }),
    );
    writeFileSync(join(workspaceRoot, 'stubs/buf.gen.yaml'), 'version: v1');
    const nodes = await createNodesV2[1](
      ['stubs/project.json', 'api/project.json'],
      { onGraphError: 'report' },
      { workspaceRoot, nxJsonConfiguration: {} },
    );
    expect(nodes).toMatchObject([
      [
        'stubs/project.json',
        {
          projects: {
            stubs: {
              metadata: {
                contractDiagnostics: {
                  protobuf: [
                    {
                      plugin: '@hao-nx-toolkit/protobuf',
                      project: 'stubs',
                      file: 'stubs/protobuf.codegen.json',
                      code: 'PROTOBUF_GRAPH_MANIFEST',
                      message: expect.stringMatching(/buf\.gen\.yaml.*v2/),
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      [
        'api/project.json',
        {
          projects: {
            api: {
              targets: {
                bundle: { executor: '@hao-nx-toolkit/protobuf:bundle' },
              },
            },
          },
        },
      ],
    ]);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('preserves a known Protobuf edge when another generated project has a missing contract', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'protobuf-report-edges-'));
  try {
    for (const [root, contract] of [
      ['orphan', 'missing'],
      ['stubs', 'api'],
    ]) {
      mkdirSync(join(workspaceRoot, root));
      writeFileSync(
        join(workspaceRoot, root, 'project.json'),
        JSON.stringify({ name: root }),
      );
      writeFileSync(
        join(workspaceRoot, root, 'protobuf.codegen.json'),
        JSON.stringify({
          contract,
          config: 'buf.gen.yaml',
          outputDirectory: 'generated',
          generatedMode: 'ephemeral',
        }),
      );
      writeFileSync(
        join(workspaceRoot, root, 'buf.gen.yaml'),
        'version: v2\nplugins: [{local: protoc-gen-go, out: generated}]',
      );
    }
    const options = { onGraphError: 'report' };
    const context = { workspaceRoot, nxJsonConfiguration: {} };
    const nodes = Object.assign(
      {},
      ...(
        await createNodesV2[1](
          ['orphan/project.json', 'stubs/project.json'],
          options,
          context,
        )
      ).map(([, result]) => result.projects),
    );
    const files = {
      projectFileMap: {
        orphan: [{ file: 'orphan/protobuf.codegen.json', hash: 'orphan' }],
        stubs: [{ file: 'stubs/protobuf.codegen.json', hash: 'stubs' }],
      },
      nonProjectFiles: [],
    };
    const dependencies = await createDependencies(options, {
      ...context,
      projects: {
        orphan: { ...nodes.orphan, root: 'orphan' },
        stubs: { ...nodes.stubs, root: 'stubs' },
        api: {
          root: 'api',
          metadata: { protobuf: { config: 'buf.yaml' } },
          targets: { bundle: { executor: '@hao-nx-toolkit/protobuf:bundle' } },
        },
      },
      fileMap: files,
      filesToProcess: files,
      externalNodes: {},
    });
    expect(dependencies).toContainEqual(
      expect.objectContaining({ source: 'stubs', target: 'api' }),
    );
    expect(dependencies).not.toContainEqual(
      expect.objectContaining({ source: 'orphan' }),
    );
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
