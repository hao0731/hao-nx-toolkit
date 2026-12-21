import type { ProjectGraph, TargetDependencyConfig } from '@nx/devkit';
import { posix } from 'node:path';
import { parseAsyncApiContractMetadata } from '../config/metadata';
import {
  asyncapiPlugin,
  parseAsyncApiPluginOptions,
  type AsyncApiPluginOptions,
} from '../config/plugin';
import {
  assertBundleOutputPath,
  projectName,
  relativePath,
} from '../generators/paths';

export interface AsyncApiContractDescriptor {
  readonly protocol: 'asyncapi';
  readonly name: string;
  readonly root: string;
  readonly entry: string;
  readonly bundle: { readonly target: string; readonly output: string };
}

export function resolveAsyncApiBundle(
  name: string,
  options?: AsyncApiPluginOptions,
): AsyncApiContractDescriptor['bundle'] {
  const { bundleDirectory, bundleTargetName } =
    parseAsyncApiPluginOptions(options);
  const output = `${bundleDirectory}/${projectName(name)}/asyncapi.yaml`;
  assertBundleOutputPath(output);
  return { target: bundleTargetName, output };
}

export function resolveAsyncApiContract(
  graph: ProjectGraph,
  name: string,
): AsyncApiContractDescriptor {
  const project = Object.hasOwn(graph.nodes, name)
    ? graph.nodes[name]
    : undefined;
  if (!project)
    throw new Error(`AsyncAPI contract project "${name}" does not exist.`);
  const { metadata, targets = {} } = project.data;
  const root =
    project.data.root === '.'
      ? '.'
      : relativePath(project.data.root, 'project root');
  const { entry } = parseAsyncApiContractMetadata(metadata?.asyncapi, name);
  const bundles = Object.entries(targets).filter(
    ([, config]) => config.executor === asyncapiPlugin + ':bundle',
  );
  if (bundles.length !== 1) {
    throw new Error(
      `Project "${name}" must have one AsyncAPI bundle target. Check bundleTargetName and plugin registration in nx.json.`,
    );
  }
  const [target, config] = bundles[0];
  const authored =
    config.options?.output ??
    config.outputs?.[0]?.replace(/^\{workspaceRoot\}\//, '');
  const output =
    typeof authored === 'string'
      ? relativePath(authored, 'bundle output')
      : undefined;
  if (
    !output ||
    /[[\]{}()*?!]/.test(output) ||
    !/\.ya?ml$/i.test(output) ||
    config.outputs?.length !== 1 ||
    config.outputs[0] !== `{workspaceRoot}/${output}`
  ) {
    throw new Error(
      `Project "${name}:${target}" must declare its exact AsyncAPI YAML bundle output. Remove conflicting outputs overrides or set bundleDirectory in nx.json.`,
    );
  }
  assertBundleOutputPath(output);
  return {
    protocol: 'asyncapi',
    name,
    root,
    entry: posix.join(root, entry),
    bundle: { target, output },
  };
}

export function createBundleDependency(
  descriptor: Pick<AsyncApiContractDescriptor, 'name' | 'bundle'>,
): TargetDependencyConfig {
  return {
    projects: [descriptor.name],
    target: descriptor.bundle.target,
    params: 'ignore',
  };
}

export function createBundleInput(
  descriptor: Pick<AsyncApiContractDescriptor, 'bundle'>,
): { dependentTasksOutputFiles: string } {
  return {
    dependentTasksOutputFiles: `**/${posix.basename(descriptor.bundle.output)}`,
  };
}
