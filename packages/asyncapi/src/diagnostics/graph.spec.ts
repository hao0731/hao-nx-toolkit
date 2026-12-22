import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createDependencies, createNodesV2 } from '../index';

it('keeps AsyncAPI validation and disables caching for an invalid report-mode entry', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'asyncapi-diagnostics-'));
  try {
    mkdirSync(join(workspaceRoot, 'events'));
    writeFileSync(
      join(workspaceRoot, 'events/project.json'),
      JSON.stringify({
        name: 'events',
        metadata: { asyncapi: { entry: 'api.yaml' } },
      }),
    );
    writeFileSync(join(workspaceRoot, 'events/api.yaml'), 'asyncapi: 2.6.0');
    const nodes = await createNodesV2[1](
      ['events/project.json'],
      { onGraphError: 'report' },
      { workspaceRoot, nxJsonConfiguration: {} },
    );
    expect(nodes).toMatchObject([
      [
        'events/project.json',
        {
          projects: {
            events: {
              targets: {
                validate: {
                  executor: '@hao-nx-toolkit/asyncapi:validate',
                  cache: false,
                },
              },
              metadata: {
                contractDiagnostics: {
                  asyncapi: [
                    {
                      plugin: '@hao-nx-toolkit/asyncapi',
                      project: 'events',
                      file: 'events/api.yaml',
                      code: 'ASYNCAPI_GRAPH_INPUT',
                      message: expect.stringContaining('asyncapi: 3.0.0'),
                    },
                  ],
                },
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

it('retains a healthy reference edge while another AsyncAPI target violates output isolation', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'asyncapi-report-edges-'));
  try {
    for (const root of ['events', 'broken', 'shared'])
      mkdirSync(join(workspaceRoot, root));
    for (const root of ['events', 'broken']) {
      writeFileSync(
        join(workspaceRoot, root, 'project.json'),
        JSON.stringify({
          name: root,
          metadata: { asyncapi: { entry: 'api.yaml' } },
        }),
      );
      writeFileSync(
        join(workspaceRoot, root, 'api.yaml'),
        'asyncapi: 3.0.0\ncomponents: { schemas: { message: { $ref: ../shared/payload.yaml } } }',
      );
    }
    writeFileSync(join(workspaceRoot, 'shared/payload.yaml'), 'type: string');
    const options = { onGraphError: 'report' };
    const context = { workspaceRoot, nxJsonConfiguration: {} };
    const nodes = Object.assign(
      {},
      ...(
        await createNodesV2[1](
          ['broken/project.json', 'events/project.json'],
          options,
          context,
        )
      ).map(([, result]) => result.projects),
    );
    nodes.broken.targets.bundle.outputs = ['{projectRoot}/api.yaml'];
    const files = {
      projectFileMap: {
        shared: [{ file: 'shared/payload.yaml', hash: 'payload' }],
      },
      nonProjectFiles: [],
    };
    const dependencies = await createDependencies(options, {
      ...context,
      projects: {
        broken: { ...nodes.broken, root: 'broken' },
        events: { ...nodes.events, root: 'events' },
        shared: { root: 'shared' },
      },
      fileMap: files,
      filesToProcess: files,
      externalNodes: {},
    });
    expect(dependencies).toContainEqual({
      source: 'events',
      target: 'shared',
      type: 'implicit',
    });
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
