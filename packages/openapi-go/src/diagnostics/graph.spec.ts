import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createDependencies, createNodesV2 } from '../index';

it.each([
  ['invalid JSON', '{', '', 'JSON'],
  ['unresolved alias', null, 'package: *missing', 'Unresolved alias'],
  [
    'excessive alias use',
    null,
    'package: &item client\nunknown: [' +
      Array(105).fill('*item').join(', ') +
      ']',
    'Reduce the number of YAML aliases',
  ],
])(
  'reports %s and still infers a sibling Go codegen target',
  async (_, manifest, yaml, message) => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'go-diagnostics-'));
    try {
      for (const root of ['broken', 'client'])
        mkdirSync(join(workspaceRoot, root));
      const clientManifest = JSON.stringify({
        contract: 'shipping',
        config: 'oapi-codegen.yaml',
        outputDirectory: 'generated',
        generatedMode: 'ephemeral',
      });
      writeFileSync(
        join(workspaceRoot, 'broken/openapi-go.json'),
        manifest ?? clientManifest,
      );
      writeFileSync(join(workspaceRoot, 'broken/oapi-codegen.yaml'), yaml);
      writeFileSync(
        join(workspaceRoot, 'client/openapi-go.json'),
        clientManifest,
      );
      writeFileSync(
        join(workspaceRoot, 'client/oapi-codegen.yaml'),
        'package: client\noutput: generated/client.gen.go\n',
      );
      const nodes = await createNodesV2[1](
        ['broken/openapi-go.json', 'client/openapi-go.json'],
        { onGraphError: 'report' },
        {
          workspaceRoot,
          nxJsonConfiguration: { plugins: ['@hao-nx-toolkit/openapi'] },
        },
      );
      expect(nodes).toMatchObject([
        [
          'broken/openapi-go.json',
          {
            projects: {
              broken: {
                metadata: {
                  contractDiagnostics: {
                    'openapi-go': [
                      {
                        plugin: '@hao-nx-toolkit/openapi-go',
                        file: 'broken/openapi-go.json',
                        code: 'OPENAPI_GO_GRAPH_MANIFEST',
                        message: expect.stringContaining(message),
                      },
                    ],
                  },
                },
              },
            },
          },
        ],
        [
          'client/openapi-go.json',
          {
            projects: {
              client: {
                targets: {
                  codegen: { executor: '@hao-nx-toolkit/openapi-go:codegen' },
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

it('restores the report-mode contract edge after repairing only the Go YAML', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'go-repaired-edge-'));
  try {
    mkdirSync(join(workspaceRoot, 'client'));
    const marker = 'client/openapi-go.json';
    const yaml = 'client/oapi-codegen.yaml';
    writeFileSync(
      join(workspaceRoot, marker),
      JSON.stringify({
        contract: 'shipping',
        config: 'oapi-codegen.yaml',
        outputDirectory: 'generated',
        generatedMode: 'ephemeral',
      }),
    );
    const options = { onGraphError: 'report' };
    const context = {
      workspaceRoot,
      nxJsonConfiguration: {
        plugins: [
          { plugin: '@hao-nx-toolkit/openapi-go', options },
          '@hao-nx-toolkit/openapi',
        ],
      },
    };
    const nativeFile = { file: yaml, hash: 'native-yaml' };
    const fileMap = {
      projectFileMap: {
        client: [{ file: marker, hash: 'unchanged' }, nativeFile],
      },
      nonProjectFiles: [],
    };
    const shipping = {
      root: 'shipping',
      metadata: { openapi: { entry: 'openapi.yaml' } },
      targets: {
        bundle: {
          executor: '@hao-nx-toolkit/openapi:bundle',
          outputs: ['{workspaceRoot}/dist/contracts/shipping/openapi.yaml'],
        },
      },
    };
    const discover = async (filesToProcess = fileMap) => {
      const [[, { projects }]] = await createNodesV2[1](
        [marker],
        options,
        context,
      );
      const client = projects?.client;
      const links = await createDependencies(options, {
        ...context,
        projects: { client: { ...client, root: 'client' }, shipping },
        fileMap,
        filesToProcess,
        externalNodes: {},
      });
      return { client, links };
    };
    writeFileSync(join(workspaceRoot, yaml), 'package: [');
    const before = await discover();
    expect(
      before.client?.metadata?.contractDiagnostics?.['openapi-go'],
    ).toHaveLength(1);
    expect(before.links).toEqual([]);

    writeFileSync(
      join(workspaceRoot, yaml),
      'package: client\noutput: generated/client.gen.go\n',
    );
    const after = await discover({
      projectFileMap: { client: [nativeFile] },
      nonProjectFiles: [],
    });
    expect(after.client?.metadata?.contractDiagnostics).toBeUndefined();
    expect(after.client?.targets?.codegen).toMatchObject({
      cache: true,
      dependsOn: [
        { target: 'bundle', projects: ['shipping'], params: 'ignore' },
      ],
    });
    expect(after.links).toEqual([
      expect.objectContaining({ source: 'client', target: 'shipping' }),
    ]);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
