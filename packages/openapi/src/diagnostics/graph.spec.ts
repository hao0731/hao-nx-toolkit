import type { CreateDependenciesContext } from '@nx/devkit';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as plugin from '../index';

it('reports an unresolved local reference without aborting dependency inference', async () => {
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
