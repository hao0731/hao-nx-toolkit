import {
  logger,
  type ProjectConfiguration,
  type ProjectGraph,
} from '@nx/devkit';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import checkGraph from '../executors/check-graph/check-graph';
import { createDependencies, createMetadata, createNodesV2 } from '../index';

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

async function createGeneratedFixture(
  workspaceRoot: string,
  generatedMode: 'ephemeral' | 'committed' = 'ephemeral',
  authoredTargets = {},
) {
  mkdirSync(join(workspaceRoot, 'stubs'));
  const marker = 'stubs/protobuf.codegen.json';
  writeFileSync(
    join(workspaceRoot, 'stubs/project.json'),
    JSON.stringify({ name: 'stubs', targets: authoredTargets }),
  );
  writeFileSync(
    join(workspaceRoot, marker),
    JSON.stringify({
      contract: 'api',
      config: 'buf.gen.yaml',
      outputDirectory: 'generated',
      generatedMode,
    }),
  );
  writeFileSync(
    join(workspaceRoot, 'stubs/buf.gen.yaml'),
    'version: v2\nplugins: [{local: protoc-gen-go, out: generated}]',
  );
  const options = { onGraphError: 'report' };
  const context = { workspaceRoot, nxJsonConfiguration: {} };
  const [[, result]] = await createNodesV2[1](
    ['stubs/project.json', marker],
    options,
    context,
  );
  const files = {
    projectFileMap: { stubs: [{ file: marker, hash: 'manifest' }] },
    nonProjectFiles: [],
  };
  return {
    options,
    context,
    files,
    projects: {
      stubs: { ...result.projects?.stubs, root: 'stubs' },
      api: {
        root: 'api',
        metadata: {
          protobuf: { config: 'buf.yaml' },
          protobufModule: undefined as string | undefined,
        },
        targets: { bundle: { executor: '@hao-nx-toolkit/protobuf:bundle' } },
      },
    },
  };
}

it('reports a replaced Protobuf codegen target and retains the known contract edge', async () => {
  const workspaceRoot = mkdtempSync(
    join(tmpdir(), 'protobuf-replaced-target-'),
  );
  try {
    const { options, context, files, projects } =
      await createGeneratedFixture(workspaceRoot);
    projects.stubs.targets = {
      codegen: { executor: '@hao-nx-toolkit/asyncapi:codegen' },
    };
    const dependencies = await createDependencies(options, {
      ...context,
      projects,
      fileMap: files,
      filesToProcess: files,
      externalNodes: {},
    });
    const metadata = createMetadata(
      { nodes: {}, dependencies: {} },
      options,
      context,
    );
    expect(metadata.stubs?.metadata.contractDiagnostics.protobuf).toEqual([
      expect.objectContaining({
        file: 'stubs/protobuf.codegen.json',
        code: 'PROTOBUF_GRAPH_DEPENDENCY',
        message: expect.stringContaining('retain the inferred'),
      }),
    ]);
    expect(dependencies).toEqual([
      { source: 'stubs', target: 'api', type: 'implicit' },
    ]);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it.each([
  ['merged drift', {}, 'retain the Protobuf drift executor'],
  [
    'merged codegen outputs',
    {},
    'retain the inferred non-continuous Protobuf codegen target',
  ],
  [
    'replaced bundle',
    {},
    'retain the inferred non-continuous Protobuf codegen target',
  ],
  [
    'authored codegen',
    { codegen: { command: 'echo authored' } },
    'Rename Protobuf target "codegen"',
  ],
  [
    'authored drift',
    { 'check-generated': { command: 'echo authored' } },
    'Rename Protobuf target "check-generated"',
  ],
])(
  'retains the Protobuf edge with %s',
  async (problem, authoredTargets, message) => {
    const workspaceRoot = mkdtempSync(
      join(tmpdir(), 'protobuf-effective-targets-'),
    );
    try {
      const { options, context, files, projects } =
        await createGeneratedFixture(
          workspaceRoot,
          'committed',
          authoredTargets,
        );
      if (problem === 'merged drift') {
        projects.stubs.targets = {
          ...projects.stubs.targets,
          'check-generated': {
            executor: '@hao-nx-toolkit/asyncapi:check-generated',
          },
        };
      } else if (problem === 'merged codegen outputs') {
        projects.stubs.targets = {
          ...projects.stubs.targets,
          codegen: {
            ...projects.stubs.targets?.codegen,
            outputs: ['{projectRoot}/wrong'],
          },
        };
      } else if (problem === 'replaced bundle') {
        projects.api.metadata.protobufModule = '.';
        projects.api.targets.bundle.executor =
          '@hao-nx-toolkit/asyncapi:bundle';
      }
      const dependencies = await createDependencies(options, {
        ...context,
        projects,
        fileMap: files,
        filesToProcess: files,
        externalNodes: {},
      });
      const diagnostic =
        createMetadata({ nodes: {}, dependencies: {} }, options, context).stubs
          ?.metadata.contractDiagnostics.protobuf ??
        projects.stubs.metadata?.contractDiagnostics?.protobuf;
      expect(diagnostic).toEqual([
        expect.objectContaining({
          file: 'stubs/protobuf.codegen.json',
          message: expect.stringContaining(message),
        }),
      ]);
      expect(dependencies).toEqual([
        { source: 'stubs', target: 'api', type: 'implicit' },
      ]);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  },
);

it('retains only a validated Protobuf contract link when its authored bundle conflicts', async () => {
  const workspaceRoot = mkdtempSync(
    join(tmpdir(), 'protobuf-authored-bundle-'),
  );
  try {
    const { options, context, files, projects } =
      await createGeneratedFixture(workspaceRoot);
    const metadata = { protobuf: { config: 'buf.yaml' } };
    const targets = { bundle: { command: 'echo authored' } };
    mkdirSync(join(workspaceRoot, 'api'));
    writeFileSync(
      join(workspaceRoot, 'api/project.json'),
      JSON.stringify({
        name: 'api',
        metadata,
        targets,
      }),
    );
    const config = join(workspaceRoot, 'api/buf.yaml');
    async function discover(contents: string) {
      writeFileSync(config, contents);
      const [[, { projects: contracts }]] = await createNodesV2[1](
        ['api/project.json'],
        options,
        context,
      );
      const api: ProjectConfiguration = {
        ...contracts?.api,
        root: 'api',
        metadata: { ...metadata, ...contracts?.api?.metadata },
        targets,
      };
      const links = await createDependencies(options, {
        ...context,
        projects: { ...projects, api },
        fileMap: files,
        filesToProcess: files,
        externalNodes: {},
      });
      return { api, links };
    }
    expect((await discover('version: v1')).links).toEqual([]);
    const { api, links } = await discover('version: v2');
    expect(api.metadata?.contractDiagnostics?.protobuf).toEqual([
      expect.objectContaining({ message: expect.stringContaining('bundle') }),
    ]);
    expect(links).toEqual([
      { source: 'stubs', target: 'api', type: 'implicit' },
    ]);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('reports one Protobuf output collision when the AsyncAPI target is replaced', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'protobuf-hidden-peer-'));
  try {
    const { options, context, files, projects } =
      await createGeneratedFixture(workspaceRoot);
    projects.stubs.metadata = {
      ...projects.stubs.metadata,
      asyncapiCodegen: true,
    };
    const manifest = join(workspaceRoot, 'stubs/asyncapi.codegen.json');
    const configure = (outputDirectory: string) =>
      writeFileSync(
        manifest,
        JSON.stringify({
          mode: 'models',
          language: 'go',
          package: 'events',
          contract: 'events',
          generatedMode: 'ephemeral',
          outputDirectory,
        }),
      );
    async function discover() {
      const dependencies = await createDependencies(options, {
        ...context,
        projects,
        fileMap: files,
        filesToProcess: files,
        externalNodes: {},
      });
      expect(dependencies).toEqual([
        { source: 'stubs', target: 'api', type: 'implicit' },
      ]);
      return createMetadata({ nodes: {}, dependencies: {} }, options, context)
        .stubs?.metadata.contractDiagnostics.protobuf;
    }

    configure('generated/events');
    const expected = [
      expect.objectContaining({
        file: 'stubs/protobuf.codegen.json',
        code: 'PROTOBUF_GRAPH_DEPENDENCY',
        message: expect.stringContaining(
          'overlaps output "stubs/generated/events"',
        ),
      }),
    ];
    expect(await discover()).toEqual(expected);

    // When AsyncAPI uses a distinct target name, its output still produces
    // one diagnostic. The manifest reservation must not duplicate it.
    const protobufTargets = projects.stubs.targets;
    projects.stubs.targets = {
      ...protobufTargets,
      events: {
        executor: '@hao-nx-toolkit/asyncapi:codegen',
        outputs: ['{projectRoot}/generated/events'],
      },
    };
    expect(await discover()).toEqual(expected);

    projects.stubs.targets = protobufTargets;
    configure('separate');
    expect(await discover()).toBeUndefined();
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
