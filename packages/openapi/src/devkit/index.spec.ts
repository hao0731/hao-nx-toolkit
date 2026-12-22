import type { ProjectConfiguration, ProjectGraph } from '@nx/devkit';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createBundleDependency,
  createBundleInput,
  readOpenApiPluginOptions,
  readOpenApiContractSources,
  resolveOpenApiBundle,
  resolveOpenApiContract,
} from './index';

const project: ProjectConfiguration = {
  root: 'contracts/openapi/shipping',
  metadata: { openapi: { entry: 'specs\\shipping.yaml' } },
  targets: {
    'package-api': {
      executor: '@hao-nx-toolkit/openapi:bundle',
      outputs: [
        '{workspaceRoot}/artifacts/spec archives/shipping-api/openapi.yaml',
      ],
    },
    bundle: { executor: 'nx:run-commands' },
  },
};

function graphWith(data: ProjectConfiguration = project): ProjectGraph {
  return {
    nodes: { 'shipping-api': { name: 'shipping-api', type: 'lib', data } },
    dependencies: {},
  };
}

function graphWithOutput(output: string): ProjectGraph {
  return graphWith({
    ...project,
    targets: {
      'package-api': {
        executor: '@hao-nx-toolkit/openapi:bundle',
        outputs: [output],
      },
    },
  });
}

describe('OpenAPI devkit', () => {
  it('reads the actual bundle target and workspace-relative paths from the graph', () => {
    expect(resolveOpenApiContract(graphWith(), 'shipping-api')).toEqual({
      name: 'shipping-api',
      root: 'contracts/openapi/shipping',
      entry: 'contracts/openapi/shipping/specs/shipping.yaml',
      bundle: {
        target: 'package-api',
        output: 'artifacts/spec archives/shipping-api/openapi.yaml',
      },
    });
  });

  it('rejects project-root output paths that escape their declaring project', () => {
    const graph = graphWithOutput(
      '{projectRoot}/../other-project/openapi.yaml',
    );
    expect(() => resolveOpenApiContract(graph, 'shipping-api')).toThrow(
      /shipping-api.*package-api.*relative path/,
    );
  });

  it('reports a missing or unregistered contract with a fix', () => {
    expect(() => resolveOpenApiContract(graphWith(), 'missing')).toThrow(
      /missing.*nx show projects/,
    );
    expect(() =>
      resolveOpenApiContract(
        graphWith({ ...project, metadata: {} }),
        'shipping-api',
      ),
    ).toThrow(/shipping-api.*metadata.openapi.*:adopt/);
  });

  it('reports an ambiguous or absent bundle target', () => {
    const invalidTargets: NonNullable<ProjectConfiguration['targets']>[] = [
      { bundle: { executor: 'nx:run-commands' } },
      {
        ...project.targets,
        other: { executor: '@hao-nx-toolkit/openapi:bundle' },
      },
    ];
    for (const targets of invalidTargets) {
      expect(() =>
        resolveOpenApiContract(
          graphWith({ ...project, targets }),
          'shipping-api',
        ),
      ).toThrow(
        /shipping-api.*exactly one OpenAPI bundle target.*bundleTargetName/,
      );
    }
  });

  it('schedules exactly the selected contract bundle without forwarding params', () => {
    const descriptor = resolveOpenApiContract(graphWith(), 'shipping-api');
    expect(createBundleDependency(descriptor)).toEqual({
      projects: ['shipping-api'],
      target: 'package-api',
      params: 'ignore',
    });
  });

  it('uses the actual bundle filename when hashing a prerequisite output', () => {
    const graph = graphWithOutput('{projectRoot}/dist/bundled contract.json');
    const descriptor = resolveOpenApiContract(graph, 'shipping-api');
    expect(descriptor.bundle.output).toBe(
      'contracts/openapi/shipping/dist/bundled contract.json',
    );
    expect(createBundleInput(descriptor)).toEqual({
      dependentTasksOutputFiles: '**/bundled contract.json',
    });
  });

  it('reads the Core options regardless of where the adapter is registered', () => {
    const nxJson = {
      plugins: [
        '@hao-nx-toolkit/openapi-go',
        {
          plugin: '@hao-nx-toolkit/openapi',
          options: {
            lintTargetName: 'verify-api',
            bundleTargetName: 'package-api',
            breakingTargetName: 'compare-api',
            bundleDirectory: 'artifacts\\spec archives',
          },
        },
      ],
    };
    expect(readOpenApiPluginOptions(nxJson)).toMatchObject({
      lintTargetName: 'verify-api',
      bundleTargetName: 'package-api',
      breakingTargetName: 'compare-api',
      bundleDirectory: 'artifacts/spec archives',
    });
  });

  it('reports absent and conflicting Core registrations', () => {
    expect(() => readOpenApiPluginOptions({})).toThrow(
      /missing from nx.json.*nx add @hao-nx-toolkit\/openapi/,
    );
    expect(() =>
      readOpenApiPluginOptions({
        plugins: [
          '@hao-nx-toolkit/openapi',
          {
            plugin: '@hao-nx-toolkit/openapi',
            options: { bundleTargetName: 'archive' },
          },
        ],
      }),
    ).toThrow(/multiple.*registrations.*Consolidate/);
  });

  it('computes the renamed bundle target and relocated output before graph inference', () => {
    expect(
      resolveOpenApiBundle('shipping-api', {
        bundleTargetName: 'package-api',
        bundleDirectory: 'artifacts\\spec archives',
      }),
    ).toEqual({
      target: 'package-api',
      output: 'artifacts/spec archives/shipping-api/openapi.yaml',
    });
  });

  it('preserves the default bundle rule for the string plugin registration', () => {
    const options = readOpenApiPluginOptions({
      plugins: ['@hao-nx-toolkit/openapi'],
    });
    expect(resolveOpenApiBundle('shipping-api', options)).toEqual({
      target: 'bundle',
      output: 'dist/contracts/shipping-api/openapi.yaml',
    });
  });
});

it('uses a one-character contract dependency root before the workspace root in either order', () => {
  const root = mkdtempSync(join(tmpdir(), 'openapi-source-owner-'));
  try {
    mkdirSync(join(root, 'api'));
    mkdirSync(join(root, 's'));
    writeFileSync(join(root, 'api/openapi.yaml'), '$ref: ../s/schema.yaml');
    writeFileSync(join(root, 's/schema.yaml'), 'type: string');
    const api = {
      name: 'api',
      type: 'lib' as const,
      data: { root: 'api', implicitDependencies: ['shared'] },
    };
    const workspace = {
      name: 'workspace',
      type: 'lib' as const,
      data: { root: '.' },
    };
    const shared = {
      name: 'shared',
      type: 'lib' as const,
      data: { root: 's' },
    };
    const contract = {
      name: 'api',
      root: 'api',
      entry: 'api/openapi.yaml',
      bundle: { target: 'bundle', output: 'dist/api.yaml' },
    };
    for (const nodes of [
      { workspace, shared, api },
      { shared, workspace, api },
    ]) {
      expect(
        readOpenApiContractSources(root, { nodes, dependencies: {} }, contract),
      ).toEqual({
        files: ['api/openapi.yaml', 's/schema.yaml'],
        references: [
          { source: 'api/openapi.yaml', reference: '../s/schema.yaml' },
        ],
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
