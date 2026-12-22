import type { ProjectConfiguration } from '@nx/devkit';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createDependencies, createMetadata, createNodesV2 } from '../index';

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
        generatedMode: 'committed',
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
    const discover = async (
      filesToProcess = fileMap,
      overrideTargets?: ProjectConfiguration['targets'],
      contract: ProjectConfiguration = shipping,
      excluded = false,
    ) => {
      const [, result] =
        (
          await createNodesV2[1](excluded ? [] : [marker], options, context)
        )[0] ?? [];
      const client = result?.projects?.client;
      const mergedProjects = {
        client: {
          ...client,
          root: 'client',
          targets: { ...client?.targets, ...overrideTargets },
        },
        shipping: contract,
      };
      const links = await createDependencies(options, {
        ...context,
        ...(excluded && {
          nxJsonConfiguration: {
            plugins: [
              {
                plugin: '@hao-nx-toolkit/openapi-go',
                options,
                exclude: ['client/**'],
              },
              '@hao-nx-toolkit/openapi',
            ],
          },
        }),
        projects: mergedProjects,
        fileMap,
        filesToProcess,
        externalNodes: {},
      });
      const metadata = createMetadata(
        {
          nodes: Object.fromEntries(
            Object.entries(mergedProjects).map(([name, data]) => [
              name,
              { name, data, type: 'lib' },
            ]),
          ),
          dependencies: {},
        },
        options,
        context,
      );
      return { client, links, metadata };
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

    const replaced = await discover(fileMap, {
      codegen: { executor: '@hao-nx-toolkit/asyncapi:codegen' },
    });
    expect(
      replaced.metadata.client?.metadata.contractDiagnostics['openapi-go'],
    ).toEqual([
      expect.objectContaining({
        file: marker,
        code: 'OPENAPI_GO_GRAPH_DEPENDENCY',
        message: expect.stringContaining('client:codegen must use'),
      }),
    ]);
    expect(replaced.links).toEqual([
      { source: 'client', target: 'shipping', type: 'implicit' },
    ]);
    const replacedDrift = await discover(fileMap, {
      'check-generated': {
        executor: '@hao-nx-toolkit/asyncapi:check-generated',
      },
    });
    expect(
      replacedDrift.metadata.client?.metadata.contractDiagnostics['openapi-go'],
    ).toEqual([
      expect.objectContaining({
        file: marker,
        message: expect.stringContaining('client:check-generated must use'),
      }),
    ]);
    expect(replacedDrift.links).toEqual([
      { source: 'client', target: 'shipping', type: 'implicit' },
    ]);
    const replacedBundle = await discover(fileMap, undefined, {
      ...shipping,
      metadata: {
        ...shipping.metadata,
        openapiContractSource: 'shipping/project.json',
      },
      targets: { bundle: { executor: '@hao-nx-toolkit/asyncapi:bundle' } },
    });
    expect(
      replacedBundle.metadata.client?.metadata.contractDiagnostics[
        'openapi-go'
      ],
    ).toEqual([
      expect.objectContaining({
        file: marker,
        message: expect.stringContaining(
          'must have exactly one OpenAPI bundle target',
        ),
      }),
    ]);
    expect(replacedBundle.links).toEqual([
      { source: 'client', target: 'shipping', type: 'implicit' },
    ]);
    const excludedClient = await discover(fileMap, undefined, shipping, true);
    expect(excludedClient.links).toEqual([]);
    expect(excludedClient.metadata.client).toBeUndefined();
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it.each([
  ['openapi-go', 'openapi-go.json', '{', 'OPENAPI_GO_GRAPH_MANIFEST'],
  [
    'asyncapi',
    'asyncapi.codegen.json',
    '{"mode":"template","template":"missing","outputDirectory":"client"}',
    'ASYNCAPI_GRAPH_MANIFEST',
  ],
  [
    'asyncapi',
    'asyncapi.codegen.json',
    '{"mode":"models","language":"go","package":"events","contract":"events","generatedMode":"ephemeral","outputDirectory":"client"}',
    undefined,
  ],
  [
    'protobuf',
    'protobuf.codegen.json',
    '{"contract":"inventory","config":"buf.gen.yaml","outputDirectory":"separate","generatedMode":"ephemeral"}',
    undefined,
  ],
])(
  'diagnoses a conflicting %s ancestor (%s, %s) while keeping the client contract edge',
  async (protocol, file, manifest, code) => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'go-ancestor-json-'));
    try {
      const root = 'parent/client';
      mkdirSync(join(workspaceRoot, root), { recursive: true });
      const parentMarker = 'parent/' + file;
      const marker = root + '/openapi-go.json';
      const yaml = root + '/oapi-codegen.yaml';
      writeFileSync(join(workspaceRoot, parentMarker), manifest);
      writeFileSync(
        join(workspaceRoot, marker),
        JSON.stringify({
          contract: 'shipping',
          config: 'oapi-codegen.yaml',
          outputDirectory: 'generated',
          generatedMode: 'ephemeral',
        }),
      );
      writeFileSync(
        join(workspaceRoot, yaml),
        'package: client\noutput: generated/client.gen.go\n',
      );
      const options = { onGraphError: 'report' };
      const context = {
        workspaceRoot,
        nxJsonConfiguration: {
          plugins: [
            { plugin: '@hao-nx-toolkit/openapi-go', options },
            '@hao-nx-toolkit/openapi',
            { plugin: '@hao-nx-toolkit/asyncapi', options },
          ],
        },
      };
      const nodes = await createNodesV2[1](
        protocol === 'openapi-go' ? [parentMarker, marker] : [marker],
        options,
        context,
      );
      const report = {
        plugin: '@hao-nx-toolkit/' + protocol,
        file: parentMarker,
        code,
        message: 'Repair the generation manifest.',
      };
      const parent =
        protocol === 'openapi-go'
          ? nodes[0][1].projects?.parent
          : code
            ? { metadata: { contractDiagnostics: { [protocol]: [report] } } }
            : protocol === 'asyncapi'
              ? { metadata: { asyncapiCodegen: true } }
              : {
                  metadata: { protobufCodegen: true },
                  targets: {
                    generate: {
                      executor: '@hao-nx-toolkit/protobuf:codegen',
                      outputs: ['{projectRoot}/client/**/*'],
                    },
                  },
                };
      const client = nodes.at(-1)?.[1].projects?.[root];
      if (code) {
        expect(parent?.metadata?.contractDiagnostics?.[protocol]).toEqual([
          expect.objectContaining({ file: parentMarker, code }),
        ]);
      }
      const fileMap = {
        projectFileMap: {
          parent: [{ file: parentMarker, hash: 'malformed' }],
          client: [
            { file: marker, hash: 'manifest' },
            { file: yaml, hash: 'native' },
          ],
        },
        nonProjectFiles: [],
      };
      const projects = {
        parent: { ...parent, root: 'parent' },
        client: { ...client, root },
        shipping: {
          root: 'shipping',
          metadata: { openapi: { entry: 'openapi.yaml' } },
          targets: {
            bundle: {
              executor: '@hao-nx-toolkit/openapi:bundle',
              outputs: ['{workspaceRoot}/dist/contracts/shipping/openapi.yaml'],
            },
          },
        },
      };
      const links = await createDependencies(options, {
        ...context,
        projects,
        fileMap,
        filesToProcess: fileMap,
        externalNodes: {},
      });
      expect(links).toEqual([
        expect.objectContaining({ source: 'client', target: 'shipping' }),
      ]);
      const metadata = createMetadata(
        {
          nodes: Object.fromEntries(
            Object.entries(projects).map(([name, data]) => [
              name,
              { name, data, type: 'lib' },
            ]),
          ),
          dependencies: {},
        },
        options,
        context,
      );
      expect(
        metadata.client?.metadata.contractDiagnostics['openapi-go'],
      ).toEqual([
        expect.objectContaining({
          file: marker,
          code: 'OPENAPI_GO_GRAPH_DEPENDENCY',
          message: expect.stringContaining(parentMarker),
        }),
      ]);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  },
);
