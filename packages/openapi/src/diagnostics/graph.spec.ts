import type { CreateDependenciesContext, HasherContext } from '@nx/devkit';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as plugin from '../index';
import { hash } from './guard';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});

it('reports missing references and propagates unexpected failures', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'openapi-diagnostics-'));
  try {
    writeFileSync(join(workspaceRoot, 'openapi.yaml'), '$ref: ./missing.yaml');
    writeFileSync(
      join(workspaceRoot, 'redocly.yaml'),
      'extends: [recommended]',
    );
    const options = { onGraphError: 'report' };
    const fileMap = {
      projectFileMap: {
        api: [
          { file: 'openapi.yaml', hash: 'api' },
          { file: 'redocly.yaml', hash: 'config' },
        ],
      },
      nonProjectFiles: [],
    };
    const context: CreateDependenciesContext = {
      workspaceRoot,
      nxJsonConfiguration: {},
      externalNodes: {},
      fileMap,
      filesToProcess: fileMap,
      projects: {
        api: {
          root: '.',
          metadata: { openapi: { entry: 'openapi.yaml' } },
          targets: {
            bundle: {
              executor: '@hao-nx-toolkit/openapi:bundle',
              outputs: [
                '{workspaceRoot}/dist/contracts/api/openapi.bundle.yaml',
              ],
            },
          },
        },
      },
    };
    expect(await plugin.createDependencies(options, context)).toEqual([]);
    expect(plugin).toHaveProperty('createMetadata', expect.any(Function));
    if (
      !('createMetadata' in plugin) ||
      typeof plugin.createMetadata !== 'function'
    )
      throw new Error('Expected the Nx metadata hook');
    expect(
      await plugin.createMetadata(
        {
          nodes: {
            api: { name: 'api', type: 'lib', data: context.projects.api },
          },
          dependencies: { api: [] },
          externalNodes: {},
        },
        options,
        context,
      ),
    ).toMatchObject({
      api: {
        metadata: {
          contractDiagnostics: {
            openapi: [
              {
                plugin: '@hao-nx-toolkit/openapi',
                project: 'api',
                file: 'openapi.yaml',
                code: 'OPENAPI_GRAPH_INPUT',
                message: expect.stringMatching(/missing\.yaml.*existing file/),
              },
            ],
          },
        },
      },
    });
    const unexpected = new TypeError('Unexpected source reader failure');
    vi.mocked(readFileSync).mockImplementationOnce(() => {
      throw unexpected;
    });
    await expect(async () =>
      plugin.createDependencies(options, context),
    ).rejects.toBe(unexpected);
    const unexpectedError = new Error('Unexpected failure reading OpenAPI');
    vi.mocked(readFileSync).mockImplementationOnce(() => {
      throw unexpectedError;
    });
    await expect(async () =>
      plugin.createDependencies(options, context),
    ).rejects.toThrow(unexpectedError.message);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('puts invalid contract metadata on the existing project without inferring targets', async () => {
  const workspaceRoot = mkdtempSync(
    join(tmpdir(), 'openapi-invalid-metadata-'),
  );
  try {
    writeFileSync(
      join(workspaceRoot, 'project.json'),
      JSON.stringify({
        name: 'api',
        metadata: { openapi: { entry: 'api.txt' } },
      }),
    );
    const nodes = await plugin.createNodesV2[1](
      ['project.json'],
      { onGraphError: 'report' },
      { workspaceRoot, nxJsonConfiguration: {} },
    );
    expect(nodes).toMatchObject([
      [
        'project.json',
        {
          projects: {
            '.': {
              metadata: {
                contractDiagnostics: {
                  openapi: [
                    {
                      plugin: '@hao-nx-toolkit/openapi',
                      project: 'api',
                      file: 'project.json',
                      code: 'OPENAPI_GRAPH_MANIFEST',
                      message: expect.stringContaining('YAML or JSON'),
                    },
                  ],
                },
              },
            },
          },
        },
      ],
    ]);
    expect(nodes[0][1].projects?.['.'].targets).toBeUndefined();
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('reports errors from independent reference branches in either order', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'openapi-branches-'));
  try {
    mkdirSync(join(workspaceRoot, 'api'));
    mkdirSync(join(workspaceRoot, 'shared'));
    writeFileSync(
      join(workspaceRoot, 'api/redocly.yaml'),
      'extends: [recommended]',
    );
    writeFileSync(join(workspaceRoot, 'shared/schema.yaml'), 'type: string');
    writeFileSync(
      join(workspaceRoot, 'api/nested.yaml'),
      '$ref: ./nested-missing.yaml',
    );
    const options = { onGraphError: 'report' };
    const api = {
      root: 'api',
      implicitDependencies: ['shared'],
      metadata: { openapi: { entry: 'openapi.yaml' } },
      targets: {
        bundle: {
          executor: '@hao-nx-toolkit/openapi:bundle',
          outputs: ['{workspaceRoot}/dist/api.yaml'],
        },
      },
    };
    const nodes = {
      api: { name: 'api', type: 'lib' as const, data: api },
      shared: {
        name: 'shared',
        type: 'lib' as const,
        data: { root: 'shared' },
      },
    };
    const fileMap = {
      projectFileMap: {
        api: ['api/openapi.yaml', 'api/redocly.yaml', 'api/nested.yaml'].map(
          (file) => ({ file, hash: file }),
        ),
        shared: [{ file: 'shared/schema.yaml', hash: 'shared' }],
      },
      nonProjectFiles: [],
    };
    const context: CreateDependenciesContext = {
      workspaceRoot,
      nxJsonConfiguration: {},
      externalNodes: {},
      fileMap,
      filesToProcess: fileMap,
      projects: { api, shared: nodes.shared.data },
    };
    const refs = [
      './missing.yaml',
      null,
      '../shared/schema.yaml',
      './nested.yaml',
    ];
    for (const ordered of [refs, [...refs].reverse()]) {
      writeFileSync(
        join(workspaceRoot, 'api/openapi.yaml'),
        JSON.stringify(ordered.map(($ref) => ({ $ref }))),
      );
      await plugin.createDependencies(options, context);
      expect(
        await plugin.createMetadata(
          { nodes, dependencies: { api: [], shared: [] }, externalNodes: {} },
          options,
          context,
        ),
      ).toMatchObject({
        api: {
          metadata: {
            contractDiagnostics: {
              openapi: expect.arrayContaining([
                expect.objectContaining({
                  plugin: '@hao-nx-toolkit/openapi',
                  project: 'api',
                  file: 'api/openapi.yaml',
                  code: 'OPENAPI_GRAPH_INPUT',
                  message:
                    'Invalid $ref. Use a local file or JSON pointer reference.',
                }),
                expect.objectContaining({
                  code: 'OPENAPI_GRAPH_INPUT',
                  message: expect.stringMatching(
                    /api\/openapi\.yaml.*"\.\/missing\.yaml".*existing file/,
                  ),
                }),
                expect.objectContaining({
                  code: 'OPENAPI_GRAPH_INPUT',
                  message: expect.stringMatching(
                    /api\/nested\.yaml.*"\.\/nested-missing\.yaml".*existing file/,
                  ),
                }),
              ]),
            },
          },
        },
      });
    }
    writeFileSync(join(workspaceRoot, 'api/openapi.yaml'), '$ref: null');
    for (const policy of [undefined, { onGraphError: 'throw' }]) {
      await expect(async () =>
        plugin.createDependencies(policy, context),
      ).rejects.toThrow(
        'Invalid $ref. Use a local file or JSON pointer reference.',
      );
    }

    writeFileSync(join(workspaceRoot, 'api/openapi.yaml'), 'components: [');
    writeFileSync(
      join(workspaceRoot, 'api/redocly.yaml'),
      'extra: { $ref: null }',
    );
    await plugin.createDependencies(options, context);
    const metadata = await plugin.createMetadata(
      { nodes, dependencies: { api: [], shared: [] }, externalNodes: {} },
      options,
      context,
    );
    expect(metadata.api.metadata.contractDiagnostics.openapi).toEqual([
      {
        plugin: '@hao-nx-toolkit/openapi',
        project: 'api',
        file: 'api/openapi.yaml',
        code: 'OPENAPI_GRAPH_INPUT',
        message:
          'api/openapi.yaml: Cannot read OpenAPI source. Fix the YAML or JSON syntax.',
      },
      {
        plugin: '@hao-nx-toolkit/openapi',
        project: 'api',
        file: 'api/redocly.yaml',
        code: 'OPENAPI_GRAPH_INPUT',
        message: 'Invalid $ref. Use a local file or JSON pointer reference.',
      },
    ]);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('reports replaced OpenAPI targets and independently validates the contract sources', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'openapi-shadowed-'));
  try {
    const options = { onGraphError: 'report' };
    const nxJsonConfiguration = {
      plugins: [{ plugin: '@hao-nx-toolkit/openapi', options }],
    };
    writeFileSync(join(workspaceRoot, 'openapi.yaml'), '$ref: ./missing.yaml');
    writeFileSync(
      join(workspaceRoot, 'redocly.yaml'),
      'extends: [recommended]',
    );
    const project = {
      name: 'api',
      metadata: { openapi: { entry: 'openapi.yaml' } },
    };
    writeFileSync(join(workspaceRoot, 'project.json'), JSON.stringify(project));
    const files = ['project.json', 'openapi.yaml', 'redocly.yaml'];
    const context = { workspaceRoot, nxJsonConfiguration };
    const [[, inferred]] = await plugin.createNodesV2[1](
      files,
      options,
      context,
    );
    // Nx can merge all three target names from a later plugin registration.
    const foreignTargets = {
      lint: { executor: '@hao-nx-toolkit/asyncapi:lint' },
      bundle: { executor: '@hao-nx-toolkit/asyncapi:bundle' },
      breaking: { executor: '@hao-nx-toolkit/asyncapi:breaking' },
    };
    const api = {
      root: '.',
      ...inferred.projects?.['.'],
      metadata: { ...project.metadata, ...inferred.projects?.['.'].metadata },
      targets: foreignTargets,
    };
    const fileMap = {
      projectFileMap: { api: files.map((file) => ({ file, hash: file })) },
      nonProjectFiles: [],
    };
    const dependenciesContext = {
      ...context,
      projects: { api },
      externalNodes: {},
      fileMap,
      filesToProcess: fileMap,
    };
    const graph = {
      nodes: { api: { name: 'api', type: 'lib' as const, data: api } },
      dependencies: { api: [] },
    };

    await plugin.createDependencies(options, dependenciesContext);
    const metadata = await plugin.createMetadata(graph, options, context);
    expect(metadata.api?.metadata.contractDiagnostics.openapi).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          plugin: '@hao-nx-toolkit/openapi',
          project: 'api',
          code: 'OPENAPI_GRAPH_TARGET',
          message: expect.stringContaining('lintTargetName'),
        }),
        expect.objectContaining({
          file: 'openapi.yaml',
          code: 'OPENAPI_GRAPH_INPUT',
          message: expect.stringContaining('./missing.yaml'),
        }),
      ]),
    );

    const healthy = {
      name: 'healthy',
      type: 'lib' as const,
      data: {
        root: 'healthy',
        targets: { bundle: { executor: '@hao-nx-toolkit/openapi:bundle' } },
      },
    };
    const task = {
      id: 'healthy:bundle',
      target: { project: 'healthy', target: 'bundle' },
      projectRoot: 'healthy',
      overrides: {},
      outputs: ['dist/healthy.yaml'],
      cache: true,
    };
    const normalHash = {
      value: 'normal-nx-hash',
      details: { command: 'bundle', nodes: {}, implicitDeps: {}, runtime: {} },
    };
    const hasherContext: HasherContext = {
      nxJsonConfiguration,
      projectsConfigurations: {
        version: 2,
        projects: { api, healthy: healthy.data },
      },
      projectGraph: {
        nodes: {
          api: {
            ...graph.nodes.api,
            data: {
              ...api,
              metadata: { ...api.metadata, ...metadata.api.metadata },
            },
          },
          healthy,
        },
        dependencies: { api: [], healthy: [] },
      },
      taskGraph: {
        roots: [task.id],
        tasks: { [task.id]: task },
        dependencies: {},
        continuousDependencies: {},
      },
      hasher: {
        hashTask: async () => normalHash,
        hashTasks: vi.fn(),
        hashTasksUpfront: vi.fn(),
      },
    };
    await expect(async () => hash(task, hasherContext)).rejects.toThrow(
      /OPENAPI_GRAPH_INPUT.*missing\.yaml/,
    );

    writeFileSync(join(workspaceRoot, 'missing.yaml'), 'openapi: 3.0.3');
    fileMap.projectFileMap.api.push({ file: 'missing.yaml', hash: 'restored' });
    await plugin.createDependencies(options, dependenciesContext);
    const repaired = await plugin.createMetadata(graph, options, context);
    expect(
      repaired.api?.metadata.contractDiagnostics.openapi.map(
        ({ code }) => code,
      ),
    ).not.toContain('OPENAPI_GRAPH_INPUT');

    hasherContext.projectGraph.nodes.api.data.metadata = {
      ...api.metadata,
      ...repaired.api.metadata,
    };
    expect(await hash(task, hasherContext)).toEqual(normalHash);

    Object.assign(api, { targets: inferred.projects?.['.'].targets });
    await plugin.createDependencies(options, dependenciesContext);
    expect(await plugin.createMetadata(graph, options, context)).toEqual({});
    // Nx can retain authored metadata when registration exclusions skip discovery.
    dependenciesContext.projects.api = {
      ...project,
      root: '.',
      targets: foreignTargets,
    };
    await plugin.createDependencies(options, dependenciesContext);
    expect(await plugin.createMetadata(graph, options, context)).toEqual({});
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
