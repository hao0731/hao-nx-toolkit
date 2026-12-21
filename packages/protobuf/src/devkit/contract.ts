import type {
  ProjectGraph,
  TargetDependencyConfig,
  TargetConfiguration,
} from '@nx/devkit';
import { posix } from 'node:path';
import { escapeOutputPath } from '../config/nx-output';
import { relativePath } from '../generators/locations';

export interface ProtobufContractDescriptor {
  readonly name: string;
  readonly protocol: 'protobuf';
  readonly root: string;
  readonly module: string;
  readonly bundle: { readonly target: string; readonly output: string };
}

export const protobufBundleExecutor = '@hao-nx-toolkit/protobuf:bundle';

export function assertBundleOutputPath(path: string): void {
  if (
    !path.endsWith('.binpb') ||
    path
      .split('/')
      .some((part) =>
        ['.git', '.nx', 'node_modules'].includes(part.toLowerCase()),
      )
  ) {
    throw new Error(
      'Bundle output must be a .binpb file outside reserved directories.',
    );
  }
}

export function bundleOutput(
  target: TargetConfiguration,
  label: string,
): string {
  const option = target.options?.outputPath;
  if (typeof option !== 'string') {
    throw new Error(
      `${label} must declare its Protobuf image output. Check the plugin registration and bundleDirectory.`,
    );
  }
  const path = relativePath(option, `${label} output`);
  assertBundleOutputPath(path);
  if (
    posix.basename(path) !== 'schema.binpb' ||
    target.outputs?.length !== 1 ||
    target.outputs[0] !== '{workspaceRoot}/' + escapeOutputPath(path)
  ) {
    throw new Error(
      `${label} must retain the inferred Protobuf image output. Set bundleDirectory in nx.json to change its location.`,
    );
  }
  return path;
}

export function resolveProtobufContract(
  graph: ProjectGraph,
  name: string,
): ProtobufContractDescriptor {
  const data = Object.hasOwn(graph.nodes, name)
    ? graph.nodes[name].data
    : undefined;
  const label = `Project "${name}"`;
  if (!data || data.metadata?.protobuf?.config !== 'buf.yaml') {
    throw new Error(
      `${label} is not an adopted Protobuf contract. Check metadata.protobuf.config.`,
    );
  }
  const root = relativePath(data.root, `${label} root`);
  const modulePath: unknown = data.metadata.protobufModule;
  if (typeof modulePath !== 'string') {
    throw new Error(
      `${label} has no inferred Protobuf module. Check plugin registration and include/exclude rules.`,
    );
  }
  const bundles = Object.entries(data.targets ?? {}).filter(
    ([, target]) => target.executor === protobufBundleExecutor,
  );
  if (bundles.length !== 1) {
    throw new Error(
      `${label} must have exactly one Protobuf bundle target. Check bundleTargetName in nx.json.`,
    );
  }
  const [target, settings] = bundles[0];
  return {
    name,
    protocol: 'protobuf',
    root,
    module: posix.join(root, relativePath(modulePath, `${label} module`)),
    bundle: { target, output: bundleOutput(settings, `${name}:${target}`) },
  };
}

export function createBundleDependency(
  descriptor: Pick<ProtobufContractDescriptor, 'name' | 'bundle'>,
): TargetDependencyConfig {
  return {
    projects: [descriptor.name],
    target: descriptor.bundle.target,
    params: 'ignore',
  };
}

export function createBundleInput(
  descriptor: Pick<ProtobufContractDescriptor, 'bundle'>,
): { dependentTasksOutputFiles: string } {
  return {
    dependentTasksOutputFiles:
      '**/' +
      escapeOutputPath(posix.basename(descriptor.bundle.output)).replace(
        /^\.\//,
        '',
      ),
  };
}
