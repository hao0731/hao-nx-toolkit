import type { CreateDependenciesContext } from '@nx/devkit';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDependencies, createMetadata } from '../index';

let context: CreateDependenciesContext;

beforeEach(() => {
  const fileMap = { nonProjectFiles: [], projectFileMap: {} };
  context = {
    workspaceRoot: mkdtempSync(join(tmpdir(), 'openapi-dependencies-')),
    nxJsonConfiguration: {},
    externalNodes: {},
    projects: {
      shipping: {
        root: 'contracts/shipping',
        metadata: { openapi: { entry: 'spec.yaml' } },
        targets: { lint: { executor: '@hao-nx-toolkit/openapi:lint' } },
      },
      shared: { root: 'shared' },
    },
    fileMap,
    filesToProcess: fileMap,
  };
  write(
    'shipping',
    'contracts/shipping/redocly.yaml',
    'extends: [recommended]',
  );
});
afterEach(() =>
  rmSync(context.workspaceRoot, { recursive: true, force: true }),
);

function write(project: string | undefined, file: string, text: string): void {
  const path = join(context.workspaceRoot, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  if (project) {
    (context.fileMap.projectFileMap[project] ??= []).push({ file, hash: text });
  }
}

function addSuppressedCodegen(
  protocol: string,
  manifest: string,
  code: string,
  manifestContents: string,
  bundleOutput: string,
) {
  const root = 'generated-client';
  const file = `${root}/${manifest}`;
  write('shipping', 'contracts/shipping/spec.yaml', 'openapi: 3.0.3');
  write(root, file, manifestContents);
  context.projects[root] = {
    root,
    metadata: {
      contractDiagnostics: {
        [protocol]: [
          {
            plugin: `@hao-nx-toolkit/${protocol}`,
            file,
            code,
            message: 'Fix the invalid generation inputs.',
          },
        ],
      },
    },
  };
  const bundle = {
    executor: '@hao-nx-toolkit/openapi:bundle',
    outputs: [`{workspaceRoot}/${bundleOutput}`],
  };
  context.projects.shipping.targets = { bundle };
  return bundle;
}

describe('Bundle output reservations', () => {
  it.each([undefined, 'throw', 'report'] as const)(
    'protects the declared Go output with Core policy %s when Nx outputs differ',
    async (policy) => {
      const options = policy ? { onGraphError: policy } : undefined;
      context.nxJsonConfiguration.plugins = [
        { plugin: '@hao-nx-toolkit/openapi', options },
        {
          plugin: '@hao-nx-toolkit/openapi-go',
          options: { onGraphError: 'report' },
        },
      ];
      write('shipping', 'contracts/shipping/spec.yaml', 'openapi: 3.0.3');
      write(
        'client',
        'client/openapi-go.json',
        JSON.stringify({
          contract: 'shipping',
          config: 'oapi-codegen.yaml',
          generatedMode: 'ephemeral',
          outputDirectory: 'generated',
        }),
      );
      context.projects.client = {
        root: 'client',
        targets: {
          codegen: {
            executor: '@hao-nx-toolkit/openapi-go:codegen',
            outputs: ['{projectRoot}/other'],
          },
        },
      };
      context.projects.shipping.targets = {
        lint: { executor: '@hao-nx-toolkit/openapi:lint' },
        breaking: {
          executor: '@hao-nx-toolkit/openapi:breaking',
          dependsOn: ['bundle'],
        },
        bundle: {
          executor: '@hao-nx-toolkit/openapi:bundle',
          dependsOn: ['lint'],
          outputs: ['{workspaceRoot}/client/generated/openapi.yaml'],
        },
      };
      const graph = { nodes: {}, dependencies: {} };
      const conflict = 'overlaps reserved output "client/generated"';
      if (policy !== 'report') {
        await expect(async () =>
          createDependencies(options, context),
        ).rejects.toThrow(conflict);
        return;
      }
      await createDependencies(options, context);
      expect(createMetadata(graph, options, context)).toMatchObject({
        shipping: {
          metadata: {
            contractDiagnostics: {
              openapi: [
                {
                  code: 'OPENAPI_GRAPH_BUNDLE_OUTPUT',
                  message: expect.stringContaining(conflict),
                },
              ],
            },
          },
        },
      });
    },
  );

  it('protects the default AsyncAPI output when its template cannot be loaded', async () => {
    const bundle = addSuppressedCodegen(
      'asyncapi',
      'asyncapi.codegen.json',
      'ASYNCAPI_GRAPH_MANIFEST',
      '{"contract":"events","mode":"template","template":"missing-template"}',
      'generated-client/generated/openapi.yaml',
    );
    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(/overlaps reserved output "generated-client\/generated"/);

    bundle.outputs = ['{workspaceRoot}/generated-client/bundle/openapi.yaml'];
    expect(await createDependencies(undefined, context)).toEqual([]);
  });

  it('protects a participating AsyncAPI output when Nx replaces its codegen target', async () => {
    const options = { onGraphError: 'report' };
    context.nxJsonConfiguration.plugins = [
      { plugin: '@hao-nx-toolkit/asyncapi', options },
    ];
    write('shipping', 'contracts/shipping/spec.yaml', 'openapi: 3.0.3');
    write(
      'client',
      'client/asyncapi.codegen.json',
      '{"contract":"events","mode":"models","language":"go","package":"events"}',
    );
    context.projects.client = {
      root: 'client',
      metadata: { asyncapiCodegen: true },
      targets: {
        codegen: {
          executor: 'nx:run-commands',
          outputs: ['{projectRoot}/other'],
        },
      },
    };
    const bundle = {
      executor: '@hao-nx-toolkit/openapi:bundle',
      outputs: ['{workspaceRoot}/client/generated/openapi.yaml'],
    };
    context.projects.shipping.targets = { bundle };
    const graph = { nodes: {}, dependencies: {} };
    await createDependencies(options, context);
    expect(createMetadata(graph, options, context)).toMatchObject({
      shipping: {
        metadata: {
          contractDiagnostics: {
            openapi: [
              {
                code: 'OPENAPI_GRAPH_BUNDLE_OUTPUT',
                message: expect.stringContaining(
                  'overlaps reserved output "client/generated"',
                ),
              },
            ],
          },
        },
      },
    });

    // An existing but excluded manifest does not acquire output ownership.
    delete context.projects.client.metadata;
    await createDependencies(options, context);
    expect(createMetadata(graph, options, context)).toEqual({});
  });

  it('detects an alias of the Protobuf output when its Buf template cannot load', async () => {
    addSuppressedCodegen(
      'protobuf',
      'protobuf.codegen.json',
      'PROTOBUF_GRAPH_MANIFEST',
      '{"contract":"inventory","config":"buf.gen.yaml","outputDirectory":"compiled/go"}',
      'alias/openapi.yaml',
    );
    const directory = join(
      context.workspaceRoot,
      'generated-client',
      'compiled',
      'go',
    );
    mkdirSync(directory, { recursive: true });
    symlinkSync(directory, join(context.workspaceRoot, 'alias'), 'junction');

    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(
      'overlaps reserved output "generated-client/compiled/go"',
    );
  });

  it('reserves the generated project when AsyncAPI explicitly declares a null output', async () => {
    addSuppressedCodegen(
      'asyncapi',
      'asyncapi.codegen.json',
      'ASYNCAPI_GRAPH_MANIFEST',
      '{"contract":"events","mode":"models","language":"go","package":"events","outputDirectory":null}',
      'generated-client/previous-output/openapi.yaml',
    );

    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow('overlaps reserved output "generated-client"');
  });

  it('reserves the generated project when a malformed manifest cannot identify its output', async () => {
    addSuppressedCodegen(
      'asyncapi',
      'asyncapi.codegen.json',
      'ASYNCAPI_GRAPH_MANIFEST',
      '[]',
      'generated-client/previous-output/openapi.yaml',
    );

    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow('overlaps reserved output "generated-client"');
  });
});

describe('Contract source ownership', () => {
  it('rejects a bundle output that would overwrite a referenced contract fragment', async () => {
    write('shipping', 'contracts/shipping/spec.yaml', '$ref: "./openapi.yaml"');
    write('shipping', 'contracts/shipping/openapi.yaml', 'type: string');
    context.projects.shipping.targets = {
      ...context.projects.shipping.targets,
      bundle: {
        executor: '@hao-nx-toolkit/openapi:bundle',
        outputs: ['{workspaceRoot}/contracts/shipping/openapi.yaml'],
      },
    };

    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(
      /shipping:bundle.*overlaps.*contracts\/shipping\/openapi.yaml/,
    );
  });

  it('rejects a bundle output declared as additional Redocly rule data', async () => {
    write('shipping', 'contracts/shipping/spec.yaml', 'openapi: 3.0.3');
    context.projects.shipping.metadata = {
      openapi: { entry: 'spec.yaml', additionalInputs: ['rules/**/*.yaml'] },
    };
    context.projects.shipping.targets = {
      ...context.projects.shipping.targets,
      bundle: {
        executor: '@hao-nx-toolkit/openapi:bundle',
        outputs: ['{projectRoot}/rules/nested/data.yaml'],
      },
    };

    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(/shipping:bundle.*overlaps.*additionalInputs/);
  });

  it('requires an explicit Nx dependency for a local reference owned by another project', async () => {
    write(
      'shipping',
      'contracts/shipping/spec.yaml',
      'openapi: 3.0.3\n$ref: ../../shared/postal-code.yaml',
    );
    write('shared', 'shared/postal-code.yaml', 'type: string');
    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(
      /contracts\/shipping\/spec.yaml.*shared\/postal-code.yaml.*implicitDependencies.*shared/,
    );

    context.projects.shipping.implicitDependencies = ['shared'];
    expect(await createDependencies(undefined, context)).toEqual([]);
  });

  it('rejects a rule file that Redocly can see but Nx excludes from hashing', async () => {
    write('shipping', 'contracts/shipping/spec.yaml', 'openapi: 3.0.3');
    write(
      'shipping',
      'contracts/shipping/redocly.yaml',
      'plugins: [./extensions.cjs]',
    );
    write(
      undefined,
      'contracts/shipping/extensions.cjs',
      'module.exports = {id: "local"}',
    );

    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(
      /contracts\/shipping\/redocly.yaml.*extensions.cjs.*cannot be tracked.*ignore/,
    );

    write(
      'shipping',
      'contracts/shipping/extensions.cjs',
      'module.exports = {id: "local"}',
    );
    expect(await createDependencies(undefined, context)).toEqual([]);
  });

  it('reports a collision if another Nx plugin replaces the configured breaking target', async () => {
    write('shipping', 'contracts/shipping/spec.yaml', 'openapi: 3.0.3');
    context.nxJsonConfiguration.plugins = [
      {
        plugin: '@hao-nx-toolkit/openapi',
        options: { breakingTargetName: 'compatibility' },
      },
    ];
    context.projects.shipping.targets = {
      lint: { executor: '@hao-nx-toolkit/openapi:lint' },
      bundle: { executor: '@hao-nx-toolkit/openapi:bundle' },
      compatibility: {
        executor: 'nx:run-commands',
        options: { command: 'echo alternate' },
      },
    };

    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(
      /contracts\/shipping.*shipping:compatibility.*breakingTargetName/,
    );
  });

  it.each([
    ['assemble', 'verify-spec'],
    ['compare-spec', 'assemble'],
  ])(
    'rejects an effective %s target that drops its %s prerequisite',
    async (target, prerequisite) => {
      write('shipping', 'contracts/shipping/spec.yaml', 'openapi: 3.0.3');
      context.nxJsonConfiguration.plugins = [
        {
          plugin: '@hao-nx-toolkit/openapi',
          options: {
            lintTargetName: 'verify-spec',
            bundleTargetName: 'assemble',
            breakingTargetName: 'compare-spec',
          },
        },
      ];
      context.projects.shipping.targets = {
        'verify-spec': { executor: '@hao-nx-toolkit/openapi:lint' },
        assemble: {
          executor: '@hao-nx-toolkit/openapi:bundle',
          dependsOn: ['verify-spec'],
          outputs: ['{workspaceRoot}/dist/shipping.yaml'],
        },
        'compare-spec': {
          executor: '@hao-nx-toolkit/openapi:breaking',
          dependsOn: ['assemble'],
        },
      };
      context.projects.shipping.targets[target].dependsOn = [
        '^' + prerequisite,
      ];

      await expect(async () =>
        createDependencies(undefined, context),
      ).rejects.toThrow(
        'shipping:' +
          target +
          ' must depend directly on shipping:' +
          prerequisite,
      );
    },
  );

  it('prevents a cached target from dropping the dependency fileset', async () => {
    write('shipping', 'contracts/shipping/spec.yaml', 'openapi: 3.0.3');
    context.projects.shipping.targets = {
      lint: {
        executor: '@hao-nx-toolkit/openapi:lint',
        cache: true,
        inputs: ['{projectRoot}/project.json'],
      },
    };
    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(/shipping:lint.*inputs.*inferred.*cache.*false/);
  });

  it('rejects a remote reference reached through a declared shared schema', async () => {
    context.projects.shipping.implicitDependencies = ['shared'];
    write(
      'shipping',
      'contracts/shipping/spec.yaml',
      '$ref: "../../shared/postal code fields.yaml#/PostalCode"',
    );
    write(
      'shared',
      'shared/postal code fields.yaml',
      'PostalCode: {$ref: "https://example.com/schema.yaml"}',
    );
    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(
      /shared\/postal code fields.yaml.*remote.*workspace-local file/,
    );
  });

  it('accepts cycles between tracked files reached from the entry', async () => {
    write(
      'shipping',
      'contracts/shipping/spec.yaml',
      '$ref: "./recursive.yaml"',
    );
    write(
      'shipping',
      'contracts/shipping/recursive.yaml',
      '$ref: "./spec.yaml"',
    );
    expect(await createDependencies(undefined, context)).toEqual([]);
  });

  it('rejects an existing shared schema missing from the Nx file map', async () => {
    context.projects.shipping.implicitDependencies = ['shared'];
    write(
      'shipping',
      'contracts/shipping/spec.yaml',
      '$ref: "../../shared/ignored.yaml"',
    );
    write(undefined, 'shared/ignored.yaml', 'type: string');
    await expect(async () =>
      createDependencies(undefined, context),
    ).rejects.toThrow(/shared\/ignored.yaml.*cannot be tracked.*nxignore/);
  });
});
