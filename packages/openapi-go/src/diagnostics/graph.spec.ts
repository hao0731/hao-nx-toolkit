import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createNodesV2 } from '../index';

it('reports an invalid Go manifest and still infers a sibling codegen target', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'go-diagnostics-'));
  try {
    for (const root of ['broken', 'client'])
      mkdirSync(join(workspaceRoot, root));
    writeFileSync(join(workspaceRoot, 'broken/openapi-go.json'), '{');
    writeFileSync(
      join(workspaceRoot, 'client/openapi-go.json'),
      JSON.stringify({
        contract: 'shipping',
        config: 'oapi-codegen.yaml',
        outputDirectory: 'generated',
        generatedMode: 'ephemeral',
      }),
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
                      message: expect.stringContaining('JSON'),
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
});
