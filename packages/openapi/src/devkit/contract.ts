import type { ProjectGraph } from '@nx/devkit';
import { posix } from 'node:path';
import { normalizeRelativePath, parseOpenApiContractMetadata } from '../config';

export interface OpenApiContractDescriptor {
  readonly name: string;
  readonly root: string;
  readonly entry: string;
  readonly bundle: { readonly target: string; readonly output: string };
}

export const openApiBundleExecutor = '@hao-nx-toolkit/openapi:bundle';

export function resolveOpenApiContract(
  graph: ProjectGraph,
  name: string,
): OpenApiContractDescriptor {
  const project = Object.hasOwn(graph.nodes, name)
    ? graph.nodes[name]
    : undefined;
  if (!project) {
    throw new Error(
      `OpenAPI contract project "${name}" does not exist. Check the project name with nx show projects.`,
    );
  }

  const { root: projectRoot, metadata, targets = {} } = project.data;
  const source = `Project "${name}" at "${projectRoot}"`;
  if (metadata?.openapi === undefined) {
    throw new Error(
      `${source} is missing metadata.openapi. Use @hao-nx-toolkit/openapi:adopt to register its OpenAPI entry.`,
    );
  }
  const { entry } = parseOpenApiContractMetadata(metadata.openapi, source);
  const root =
    projectRoot === '.'
      ? '.'
      : normalizeRelativePath(projectRoot, `${source} root`);
  const bundles = Object.entries(targets).filter(
    ([, target]) => target.executor === openApiBundleExecutor,
  );
  if (bundles.length !== 1) {
    throw new Error(
      `${source} must have exactly one OpenAPI bundle target. Check Core registration and bundleTargetName in nx.json.`,
    );
  }

  const [target, config] = bundles[0];
  if (config.outputs?.length !== 1) {
    throw new Error(
      `${source} target "${target}" must declare exactly one bundle file in outputs.`,
    );
  }
  const output = config.outputs[0];
  const outputLabel = `${source} target "${target}" output`;
  const projectRelative = output.startsWith('{projectRoot}/');
  const relative = normalizeRelativePath(
    projectRelative
      ? output.slice('{projectRoot}/'.length)
      : output.replace(/^\{workspaceRoot\}\//, ''),
    outputLabel,
  );
  return {
    name,
    root,
    entry: posix.join(root, entry),
    bundle: {
      target,
      output: projectRelative ? posix.join(root, relative) : relative,
    },
  };
}
