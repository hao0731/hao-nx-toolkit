import type { ProjectConfiguration, ProjectGraph } from '@nx/devkit';
import { describe, expect, it } from 'vitest';
import {
  createBundleDependency,
  createBundleInput,
  readOpenApiPluginOptions,
  resolveOpenApiBundle,
  resolveOpenApiContract,
} from './index';

const project: ProjectConfiguration = {
  root: 'contracts/openapi/auth',
  metadata: { openapi: { entry: 'specs\\auth.yaml' } },
  targets: {
    'package-api': {
      executor: '@hao-nx-toolkit/openapi:bundle',
      outputs: [
        '{workspaceRoot}/artifacts/spec archives/auth-api/openapi.yaml',
      ],
    },
    bundle: { executor: 'nx:run-commands' },
  },
};

function graphWith(data: ProjectConfiguration = project): ProjectGraph {
  return {
    nodes: { 'auth-api': { name: 'auth-api', type: 'lib', data } },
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
    expect(resolveOpenApiContract(graphWith(), 'auth-api')).toEqual({
      name: 'auth-api',
      root: 'contracts/openapi/auth',
      entry: 'contracts/openapi/auth/specs/auth.yaml',
      bundle: {
        target: 'package-api',
        output: 'artifacts/spec archives/auth-api/openapi.yaml',
      },
    });
  });

  it('rejects project-root output paths that escape their declaring project', () => {
    const graph = graphWithOutput(
      '{projectRoot}/../other-project/openapi.yaml',
    );
    expect(() => resolveOpenApiContract(graph, 'auth-api')).toThrow(
      /auth-api.*package-api.*relative path/,
    );
  });

  it('reports a missing or unregistered contract with a fix', () => {
    expect(() => resolveOpenApiContract(graphWith(), 'missing')).toThrow(
      /missing.*nx show projects/,
    );
    expect(() =>
      resolveOpenApiContract(
        graphWith({ ...project, metadata: {} }),
        'auth-api',
      ),
    ).toThrow(/auth-api.*metadata.openapi.*:adopt/);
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
        resolveOpenApiContract(graphWith({ ...project, targets }), 'auth-api'),
      ).toThrow(
        /auth-api.*exactly one OpenAPI bundle target.*bundleTargetName/,
      );
    }
  });

  it('schedules exactly the selected contract bundle without forwarding params', () => {
    const descriptor = resolveOpenApiContract(graphWith(), 'auth-api');
    expect(createBundleDependency(descriptor)).toEqual({
      projects: ['auth-api'],
      target: 'package-api',
      params: 'ignore',
    });
  });

  it('uses the actual bundle filename when hashing a prerequisite output', () => {
    const graph = graphWithOutput('{projectRoot}/dist/bundled contract.json');
    const descriptor = resolveOpenApiContract(graph, 'auth-api');
    expect(descriptor.bundle.output).toBe(
      'contracts/openapi/auth/dist/bundled contract.json',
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
      resolveOpenApiBundle('auth-api', {
        bundleTargetName: 'package-api',
        bundleDirectory: 'artifacts\\spec archives',
      }),
    ).toEqual({
      target: 'package-api',
      output: 'artifacts/spec archives/auth-api/openapi.yaml',
    });
  });

  it('preserves the default bundle rule for the string plugin registration', () => {
    const options = readOpenApiPluginOptions({
      plugins: ['@hao-nx-toolkit/openapi'],
    });
    expect(resolveOpenApiBundle('auth-api', options)).toEqual({
      target: 'bundle',
      output: 'dist/contracts/auth-api/openapi.yaml',
    });
  });
});
