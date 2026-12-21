import {
  createProjectGraphAsync,
  readJson,
  readNxJson,
  writeJson,
  type ProjectConfiguration,
  type ProjectGraph,
  type Tree,
} from '@nx/devkit';
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { escapeOutputPath } from '../../config/nx-output';
import {
  codegenProjectFiles,
  workspaceCodegenRuntime,
} from '../../config/plugin';
import { codegenExecutor } from '../../graph/validate-generated';
import { loadCodegen } from '../../tools/codegen-identity';
import { checkLocation, checkProjectName, relativePath } from '../locations';

export interface ConnectOptions {
  consumer: string;
  generated: string;
  targets?: string;
}

export default async function connect(tree: Tree, options: ConnectOptions) {
  const graph = await createProjectGraphAsync();
  const generated = lookup(graph, options.generated);
  const target = Object.entries(generated.targets ?? {}).find(
    ([, configuration]) => configuration.executor === codegenExecutor,
  )?.[0];
  if (!target || generated.metadata?.protobufCodegen !== true) {
    throw new Error(
      `Project "${options.generated}" needs an inferred Protobuf codegen target.`,
    );
  }
  const settings = loadCodegen(
    tree.root,
    generated.root,
    undefined,
    workspaceCodegenRuntime(
      readNxJson(tree) ?? {},
      generated.root,
      codegenProjectFiles(tree.root, generated.root),
    ),
  );
  planConnection(
    tree,
    graph,
    options,
    target,
    settings.outputPath,
    settings.contract,
  )();
}

export function planConnection(
  tree: Tree,
  graph: ProjectGraph,
  { consumer, generated, targets }: ConnectOptions,
  codegenTarget: string,
  outputPath: string,
  contract: string,
) {
  const resolved = lookup(graph, consumer);
  if (reaches(graph, [generated, contract], consumer)) {
    throw new Error(
      `Connecting "${consumer}" to "${generated}" would create a project dependency cycle.`,
    );
  }
  if (resolved.implicitDependencies?.includes('!' + generated)) {
    throw new Error(
      `Remove the explicit exclusion of "${generated}" before connecting "${consumer}".`,
    );
  }
  const targetNames = new Set(
    (targets ?? 'build,test').split(',').map((name) => name.trim()),
  );
  const root = relativePath(resolved.root, 'Consumer root');
  const projectFile = posix.join(root, 'project.json');
  const manifestFile = posix.join(root, 'package.json');
  const packaged = !tree.isFile(projectFile) && tree.isFile(manifestFile);
  const file = packaged ? manifestFile : projectFile;
  checkLocation(tree, file);
  const document = tree.isFile(file)
    ? readJson(tree, file)
    : { name: consumer };
  if (packaged && (document.nx?.name ?? document.name) !== consumer) {
    throw new Error(
      `Cannot identify "${file}" as the configuration for "${consumer}". Declare it in project.json first.`,
    );
  }

  const configuration: Partial<ProjectConfiguration> = packaged
    ? (document.nx ?? {})
    : document;
  const next = { ...configuration, targets: { ...configuration.targets } };
  const dependency = {
    projects: [generated],
    target: codegenTarget,
    params: 'ignore' as const,
  };
  const output = {
    dependentTasksOutputFiles: escapeOutputPath(outputPath) + '/**/*',
  };
  for (const name of targetNames) {
    const effective = Object.hasOwn(resolved.targets ?? {}, name)
      ? resolved.targets?.[name]
      : undefined;
    if (!effective)
      throw new Error(
        `Consumer "${consumer}" has no target "${name}". Select existing targets with --targets.`,
      );
    const current = configuration.targets?.[name];
    if (
      effective.dependsOn?.some(
        (entry) =>
          typeof entry !== 'string' &&
          Array.isArray(entry.projects) &&
          entry.projects.includes(generated) &&
          entry.target !== codegenTarget &&
          !Object.hasOwn(
            graph.nodes[generated]?.data.targets ?? {},
            entry.target,
          ),
      )
    ) {
      throw new Error(
        `Review the obsolete "${generated}" prerequisite on "${consumer}:${name}" and remove it before rerunning connect.`,
      );
    }
    next.targets[name] = {
      ...current,
      dependsOn: append(
        current?.dependsOn,
        effective.dependsOn,
        ['...'],
        dependency,
      ),
      inputs: append(
        current?.inputs,
        effective.inputs,
        ['default', '^default'],
        output,
      ),
    };
  }
  if (
    !(graph.dependencies[consumer] ?? []).some(
      (edge) => edge.target === generated,
    )
  ) {
    next.implicitDependencies = [
      ...new Set([...(next.implicitDependencies ?? []), generated]),
    ];
  }
  return () => {
    if (!isDeepStrictEqual(configuration, next)) {
      writeJson(tree, file, packaged ? { ...document, nx: next } : next);
    }
  };
}

function append<T>(
  own: T[] | undefined,
  effective: T[] | undefined,
  fallback: string[],
  entry: T,
): (T | string)[] | undefined {
  if ((effective ?? own)?.some((item) => isDeepStrictEqual(item, entry)))
    return own;
  const base = own ?? (effective === undefined ? fallback : ['...']);
  return [...base, entry];
}

function lookup(graph: ProjectGraph, name: string) {
  checkProjectName(name);
  if (!Object.hasOwn(graph.nodes, name))
    throw new Error(`Unknown Nx project "${name}".`);
  return graph.nodes[name].data;
}

function reaches(graph: ProjectGraph, starts: string[], end: string): boolean {
  const visited = new Set<string>();
  const pending = [...starts];
  for (const name of pending) {
    if (name === end) return true;
    if (visited.has(name)) continue;
    visited.add(name);
    for (const edge of graph.dependencies[name] ?? [])
      pending.push(edge.target);
  }
  return false;
}
