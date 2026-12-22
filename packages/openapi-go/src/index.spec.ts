import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { createNodesV2, createDependencies, createMetadata } from './index';

describe('openapi-go', () => {
  it('does not infer a project without matching configuration', async () => {
    const [, inferProjects] = createNodesV2;
    await expect(
      Promise.resolve(
        inferProjects([], undefined, {
          workspaceRoot: process.cwd(),
          nxJsonConfiguration: {},
        }),
      ),
    ).resolves.toEqual([]);
  });
});

const core = {
  plugin: '@hao-nx-toolkit/openapi',
  options: { bundleTargetName: 'assemble', bundleDirectory: 'out/contracts' },
};
const manifest = 'libs/client/openapi-go.json';
const projectRoot = 'libs/client';

function fixture(generatedMode = 'ephemeral') {
  const root = mkdtempSync(join(tmpdir(), 'openapi-go-graph-'));
  mkdirSync(join(root, projectRoot), { recursive: true });
  writeFileSync(
    join(root, manifest),
    JSON.stringify({
      contract: 'shipping-api',
      config: 'oapi-codegen.yaml',
      outputDirectory: 'generated',
      generatedMode,
    }),
  );
  writeFileSync(
    join(root, projectRoot, 'oapi-codegen.yaml'),
    'package: client\noutput: generated/client.gen.go\n',
  );
  return root;
}

async function infer(root: string, options?: Record<string, string>) {
  const [, inferProjects] = createNodesV2;
  return inferProjects([manifest], options, {
    workspaceRoot: root,
    nxJsonConfiguration: { plugins: ['@hao-nx-toolkit/openapi-go', core] },
  });
}

it('infers a Go generation target from the manifest and custom Core bundle settings', async () => {
  const root = fixture();
  try {
    expect(await infer(root)).toEqual([
      [
        manifest,
        {
          projects: {
            [projectRoot]: {
              targets: {
                codegen: expect.objectContaining({
                  executor: '@hao-nx-toolkit/openapi-go:codegen',
                  cache: true,
                  dependsOn: [
                    {
                      projects: ['shipping-api'],
                      target: 'assemble',
                      params: 'ignore',
                    },
                  ],
                  outputs: ['{projectRoot}/generated'],
                  inputs: expect.arrayContaining([
                    '{projectRoot}/openapi-go.json',
                    '{projectRoot}/oapi-codegen.yaml',
                    { dependentTasksOutputFiles: '**/openapi.yaml' },
                  ]),
                }),
              },
            },
          },
        },
      ],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('treats bracketed generated directories as literal Nx cache outputs', async () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, manifest),
      JSON.stringify({
        contract: 'shipping-api',
        config: 'oapi-codegen.yaml',
        outputDirectory: 'nested/generated [Go]',
        generatedMode: 'ephemeral',
      }),
    );
    writeFileSync(
      join(root, projectRoot, 'oapi-codegen.yaml'),
      'package: client\noutput: nested/generated [Go]/client.gen.go\n',
    );
    const context = await dependencyContext(root);
    expect(context.projects.client.targets?.codegen.outputs).toEqual([
      '{projectRoot}/nested/generated [[]Go[]]/**/*',
    ]);
    await expect(createDependencies(undefined, context)).resolves.toHaveLength(
      1,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('infers an uncached drift check only for committed output and honors renamed targets', async () => {
  const root = fixture('committed');
  try {
    const options = {
      codegenTargetName: 'generate-go',
      checkGeneratedTargetName: 'verify-go',
    };
    const [[, { projects }]] = await infer(root, options);
    const targets = projects?.[projectRoot].targets;
    expect(Object.keys(targets ?? {}).sort()).toEqual([
      'generate-go',
      'verify-go',
    ]);
    expect(targets?.['verify-go']).toMatchObject({
      executor: '@hao-nx-toolkit/openapi-go:check-generated',
      cache: false,
      outputs: [],
      dependsOn: [
        { projects: ['shipping-api'], target: 'assemble', params: 'ignore' },
      ],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function dependencyContext(root: string) {
  const [[, { projects }]] = await infer(root);
  const fileMap = {
    projectFileMap: {
      'shipping-api': [],
      client: [
        { file: manifest, hash: 'fixture-manifest' },
        { file: 'libs/client/oapi-codegen.yaml', hash: 'fixture-config' },
      ],
    },
    nonProjectFiles: [],
  };
  return {
    workspaceRoot: root,
    nxJsonConfiguration: { plugins: ['@hao-nx-toolkit/openapi-go', core] },
    projects: {
      client: { ...projects?.[projectRoot], root: projectRoot },
      'shipping-api': {
        root: 'contracts/shipping',
        metadata: { openapi: { entry: 'openapi.yaml' } },
        targets: {
          assemble: {
            executor: '@hao-nx-toolkit/openapi:bundle',
            outputs: [
              '{workspaceRoot}/out/contracts/shipping-api/openapi.yaml',
            ],
          },
        },
      },
    },
    fileMap,
    filesToProcess: fileMap,
    externalNodes: {},
  };
}
it('attaches the manifest dependency to the generated project for affected selection', async () => {
  const root = fixture();
  try {
    expect(
      await createDependencies(undefined, await dependencyContext(root)),
    ).toEqual([
      {
        source: 'client',
        sourceFile: manifest,
        target: 'shipping-api',
        type: 'static',
      },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  {
    protocol: 'protobuf',
    manifestFile: 'protobuf.codegen.json',
    output: { outputDirectory: 'generated' },
  },
  {
    protocol: 'asyncapi',
    manifestFile: 'asyncapi.codegen.json',
    output: {},
  },
])(
  'reports a co-located $protocol output collision and retains the Go contract edge',
  async ({ protocol, manifestFile, output }) => {
    const root = fixture();
    try {
      const context = await dependencyContext(root);
      const options = { onGraphError: 'report' };
      const foreignManifest = 'libs/client/' + manifestFile;
      writeFileSync(
        join(root, foreignManifest),
        JSON.stringify({ contract: 'inventory', ...output }),
      );
      context.projects.client.targets = {
        ...context.projects.client.targets,
        'gen-foreign': {
          executor: '@hao-nx-toolkit/' + protocol + ':codegen',
          outputs: ['{projectRoot}/other'],
        },
      };
      await expect(createDependencies(options, context)).resolves.toEqual([
        { source: 'client', target: 'shipping-api', type: 'implicit' },
      ]);
      expect(
        createMetadata({ nodes: {}, dependencies: {} }, options, context),
      ).toEqual({
        client: {
          metadata: {
            contractDiagnostics: {
              'openapi-go': [
                {
                  plugin: '@hao-nx-toolkit/openapi-go',
                  code: 'OPENAPI_GO_GRAPH_DEPENDENCY',
                  file: manifest,
                  project: 'client',
                  message: expect.stringContaining(
                    'overlaps reserved output "libs/client/generated" from "' +
                      foreignManifest +
                      '"',
                  ),
                },
              ],
            },
          },
        },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.each(['libs/client/generated/openapi.yaml', 'libs/client'])(
  'rejects another contract bundle overlapping Go output at %s',
  async (bundle) => {
    const root = fixture();
    try {
      const context = await dependencyContext(root);
      await expect(
        createDependencies(undefined, {
          ...context,
          projects: {
            ...context.projects,
            audit: {
              root: 'contracts/audit',
              metadata: { openapi: { entry: 'openapi.yaml' } },
              targets: {
                assemble: {
                  executor: '@hao-nx-toolkit/openapi:bundle',
                  outputs: ['{workspaceRoot}/' + bundle],
                },
              },
            },
          },
        }),
      ).rejects.toThrow(/libs\/client\/generated.*overlaps.*audit:assemble/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it('rejects native configuration that exists but is ignored by Nx', async () => {
  const root = fixture();
  try {
    const context = await dependencyContext(root);
    context.fileMap.projectFileMap.client.pop();
    await expect(createDependencies(undefined, context)).rejects.toThrow(
      /oapi-codegen\.yaml.*Nx.*ignore/i,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('hashes an explicitly configured template outside the conventional templates directory', async () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, projectRoot, 'custom template.tmpl'),
      '// generated',
    );
    writeFileSync(
      join(root, projectRoot, 'oapi-codegen.yaml'),
      [
        'package: client',
        'output: generated/client.gen.go',
        'output-options:',
        '  user-templates:',
        '    imports.tmpl: custom template.tmpl',
      ].join('\n'),
    );
    const [[, { projects }]] = await infer(root);
    const target = projects?.[projectRoot].targets?.codegen;
    expect(target?.inputs).toContain(
      '{workspaceRoot}/libs/client/custom template.tmpl',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('rejects an authored target with a different executor and names the conflicting option', async () => {
  const root = fixture('committed');
  try {
    writeFileSync(
      join(root, projectRoot, 'project.json'),
      JSON.stringify({
        name: 'generated-client',
        targets: { 'generate-go': { command: 'go generate ./...' } },
      }),
    );
    await expect(
      infer(root, { codegenTargetName: 'generate-go' }),
    ).rejects.toThrow(
      /libs\/client\/project\.json.*generated-client.*generate-go.*codegenTargetName/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('rejects an inputs override that would omit the bundle from the codegen cache key', async () => {
  const root = fixture();
  try {
    const context = await dependencyContext(root);
    const codegen = context.projects.client.targets?.codegen;
    if (!codegen) throw new Error('Expected a codegen target');
    codegen.inputs = ['{projectRoot}/openapi-go.json'];
    await expect(createDependencies(undefined, context)).rejects.toThrow(
      /client:codegen.*inputs.*bundle/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('validates a stale contract name even when Nx reuses the manifest file edge', async () => {
  const root = fixture();
  try {
    const context = await dependencyContext(root);
    context.filesToProcess = {
      projectFileMap: { 'shipping-api': [], client: [] },
      nonProjectFiles: [],
    };
    expect(await createDependencies(undefined, context)).toEqual([]);
    delete (context.projects as Record<string, unknown>)['shipping-api'];
    await expect(createDependencies(undefined, context)).rejects.toThrow(
      /openapi-go\.json.*shipping-api.*does not exist/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const sharedTemplate = 'libs/go-templates/imports [shared].tmpl';

function useSharedTemplate(
  root: string,
  path = '../go-templates/imports [shared].tmpl',
) {
  mkdirSync(join(root, 'libs/go-templates'));
  writeFileSync(join(root, sharedTemplate), '// Shared imports');
  writeFileSync(
    join(root, projectRoot, 'oapi-codegen.yaml'),
    [
      'package: client',
      'output: generated/client.gen.go',
      'output-options:',
      '  user-templates:',
      `    imports.tmpl: '${path}'`,
    ].join('\n'),
  );
}

it('hashes a sibling project template with a workspace-relative fileset', async () => {
  const root = fixture();
  try {
    useSharedTemplate(root);
    const [[, { projects }]] = await infer(root);
    const target = projects?.[projectRoot].targets?.codegen;
    expect(target?.inputs).toContain(
      '{workspaceRoot}/libs/go-templates/imports [[]shared[]].tmpl',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('requires an explicit dependency on the Nx project that tracks the shared template', async () => {
  const root = fixture();
  try {
    useSharedTemplate(root);
    const context = await dependencyContext(root);
    const projects = {
      ...context.projects,
      client: {
        ...context.projects.client,
        implicitDependencies: ['go-templates'],
      },
      'go-templates': { root: 'libs/go-templates' },
    };
    const fileMap = {
      ...context.fileMap,
      projectFileMap: {
        ...context.fileMap.projectFileMap,
        'go-templates': [{ file: sharedTemplate, hash: 'fixture-template' }],
      },
    };
    await expect(
      createDependencies(undefined, { ...context, projects, fileMap }),
    ).resolves.toEqual([
      {
        source: 'client',
        sourceFile: manifest,
        target: 'shipping-api',
        type: 'static',
      },
    ]);
    projects.client.implicitDependencies = [];
    await expect(
      createDependencies(undefined, { ...context, projects, fileMap }),
    ).rejects.toThrow(/go-templates.*implicitDependencies.*client/);

    projects.client.implicitDependencies = ['go-templates'];
    fileMap.projectFileMap['go-templates'] = [];
    await expect(
      createDependencies(undefined, { ...context, projects, fileMap }),
    ).rejects.toThrow(/template.*Nx file map.*ignore/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('rejects a template path that leaves the workspace', async () => {
  const root = fixture();
  try {
    useSharedTemplate(root, '../../../outside.tmpl');
    await expect(infer(root)).rejects.toThrow(/inside the workspace/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('rejects shared templates reached via a symbolic link', async () => {
  const root = fixture();
  try {
    useSharedTemplate(root, '../linked-templates/imports [shared].tmpl');
    symlinkSync(
      join(root, 'libs/go-templates'),
      join(root, 'libs/linked-templates'),
      'junction',
    );
    await expect(infer(root)).rejects.toThrow(/symbolic link/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
