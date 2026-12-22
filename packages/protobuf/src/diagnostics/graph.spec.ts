import { logger, type ProjectGraph } from '@nx/devkit';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import checkGraph from '../executors/check-graph/check-graph';
import { createDependencies, createNodesV2 } from '../index';

it.each([
  ['unsupported template version', 'version: v1', /buf\.gen\.yaml.*v2/],
  [
    'unresolved alias',
    'version: v2\nplugins: *missing',
    /buf\.gen\.yaml.*Unresolved alias/,
  ],
  [
    'excessive alias use',
    'version: v2\nvalue: &item test\nplugins: [' +
      Array(105).fill('*item').join(', ') +
      ']',
    /buf\.gen\.yaml.*Reduce the number of YAML aliases/,
  ],
])(
  'reports %s without losing the Protobuf bundle target',
  async (_, source, message) => {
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
      writeFileSync(join(workspaceRoot, 'stubs/buf.gen.yaml'), source);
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
                        message: expect.stringMatching(message),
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
  },
);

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

it('keeps a project with a null manifest visible and fails the workspace graph check', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'protobuf-null-manifest-'));
  const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  try {
    mkdirSync(join(workspaceRoot, 'stubs'));
    writeFileSync(
      join(workspaceRoot, 'stubs/project.json'),
      '{"name":"stubs"}',
    );
    writeFileSync(join(workspaceRoot, 'stubs/protobuf.codegen.json'), 'null');
    const context = { workspaceRoot, nxJsonConfiguration: {} };
    const projects = Object.assign(
      {},
      ...(
        await createNodesV2[1](
          ['stubs/project.json', 'stubs/protobuf.codegen.json'],
          { onGraphError: 'report' },
          context,
        )
      ).map(([, result]) => result.projects),
    );
    const message = 'stubs/protobuf.codegen.json must be a JSON object.';
    expect(projects.stubs?.metadata?.contractDiagnostics?.protobuf).toEqual([
      {
        plugin: '@hao-nx-toolkit/protobuf',
        project: 'stubs',
        file: 'stubs/protobuf.codegen.json',
        code: 'PROTOBUF_GRAPH_MANIFEST',
        message,
      },
    ]);
    expect(projects.stubs.targets?.codegen).toBeUndefined();
    const projectGraph: ProjectGraph = {
      nodes: {
        stubs: {
          name: 'stubs',
          type: 'lib',
          data: { root: 'stubs', ...projects.stubs },
        },
      },
      dependencies: { stubs: [] },
    };
    await expect(
      checkGraph(
        {},
        {
          root: workspaceRoot,
          cwd: workspaceRoot,
          isVerbose: false,
          nxJsonConfiguration: {},
          projectsConfigurations: { version: 2, projects: {} },
          projectGraph,
        },
      ),
    ).resolves.toEqual({ success: false });
    expect(error).toHaveBeenCalledWith(
      '[@hao-nx-toolkit/protobuf PROTOBUF_GRAPH_MANIFEST] stubs/protobuf.codegen.json (stubs): ' +
        message,
    );
  } finally {
    error.mockRestore();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
