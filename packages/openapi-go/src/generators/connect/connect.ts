import {
  createProjectGraphAsync,
  readJson,
  readNxJson,
  writeJson,
  type ProjectConfiguration,
  type ProjectGraph,
  type TargetConfiguration,
  type Tree,
} from '@nx/devkit';
import {
  assertGeneratorFilesVisible,
  normalizeRelativePath,
} from '@hao-nx-toolkit/openapi/devkit';
import { join, posix } from 'node:path';
import { lstatSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { readOpenApiGoPluginOptions } from '../../config/plugin';
import { readGeneratedProject } from '../../config/project';
import {
  readConnections,
  type ConsumerConnection,
} from '../../graph/connections';
import { codegenExecutor } from '../../graph/create-nodes';
import { literalGlob } from '../../graph/paths';
import type { ConnectGeneratorSchema } from './schema';

interface GeneratedOutput {
  name: string;
  outputFile: string;
  outputDirectory: string;
  contract: string;
}

function project(graph: ProjectGraph, name: string, option: string) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error(`Specify a project name with --${option}.`);
  }
  const node = Object.hasOwn(graph.nodes, name) ? graph.nodes[name] : undefined;
  if (!node) {
    throw new Error(
      `Project "${name}" from --${option} does not exist. Run nx show projects to find its name.`,
    );
  }
  return node.data;
}

function hasPath(graph: ProjectGraph, start: string, end: string) {
  const queue = [start];
  const visited = new Set<string>();
  for (const node of queue) {
    if (node === end) return true;
    if (visited.has(node)) continue;
    visited.add(node);
    for (const edge of graph.dependencies[node] ?? []) queue.push(edge.target);
  }
  return false;
}

function editConfiguration(
  tree: Tree,
  name: string,
  { root, metadata }: ProjectConfiguration,
) {
  const directory =
    root === '.' ? root : normalizeRelativePath(root, 'Consumer project root');
  const projectFile = posix.join(directory, 'project.json');
  const packageFile = posix.join(directory, 'package.json');
  const packageConfig = !tree.exists(projectFile) && tree.isFile(packageFile);
  const file = packageConfig ? packageFile : projectFile;
  for (let path = file; path !== '.'; path = posix.dirname(path)) {
    if (
      lstatSync(join(tree.root, path), {
        throwIfNoEntry: false,
      })?.isSymbolicLink()
    ) {
      throw new Error(
        `Cannot update "${file}" through a symbolic link. Move its configuration inside the workspace.`,
      );
    }
  }
  const document = tree.exists(file) ? readJson(tree, file) : { name };
  if (
    packageConfig &&
    (metadata?.js?.packageName !== document.name ||
      (document.nx?.name ?? document.name) !== name)
  ) {
    throw new Error(
      `Cannot safely edit "${file}" because Nx does not identify it as the configuration for the resolved consumer "${name}". Declare the consumer in project.json and verify its resolved targets before connecting.`,
    );
  }
  const config: ProjectConfiguration = packageConfig
    ? (document.nx ?? {})
    : document;
  return {
    path: file,
    config,
    write(next: ProjectConfiguration) {
      writeJson(tree, file, packageConfig ? { ...document, nx: next } : next);
    },
  };
}

function connectionDependency(generated: string, codegen: string) {
  return { projects: [generated], target: codegen, params: 'ignore' as const };
}

function mergeEntry<T>(
  own: T[] | undefined,
  effective: T[] | undefined,
  fallback: (T | string)[],
  addition: T,
  previous: { entry: T; owned: boolean } | undefined,
  onConflict: () => never,
): { entries: (T | string)[] | undefined; owned: boolean } {
  const matches = (entry: T, candidate: T) =>
    isDeepStrictEqual(entry, candidate);
  if (previous && !matches(previous.entry, addition)) {
    const previouslyAuthored =
      own?.filter((entry) => matches(entry, previous.entry)) ?? [];
    const previouslyEffective =
      effective?.filter((entry) => matches(entry, previous.entry)) ?? [];
    if (
      previouslyAuthored.length > 1 ||
      previouslyEffective.length > previouslyAuthored.length ||
      (!previous.owned && previouslyAuthored.length > 0)
    )
      onConflict();
    if (
      previouslyAuthored.length === 1 &&
      !own?.some((entry) => matches(entry, addition)) &&
      !effective?.some((entry) => matches(entry, addition))
    ) {
      return {
        entries: own?.map((entry) =>
          matches(entry, previous.entry) ? addition : entry,
        ),
        owned: true,
      };
    }
    own = own?.filter((entry) => !matches(entry, previous.entry));
  }
  if (own?.some((entry) => matches(entry, addition))) {
    return {
      entries: own,
      owned: Boolean(previous?.owned && matches(previous.entry, addition)),
    };
  }
  if (effective?.some((entry) => matches(entry, addition))) {
    return { entries: own, owned: false };
  }
  return {
    entries: [
      ...(own ?? (effective === undefined ? fallback : ['...'])),
      addition,
    ],
    owned: true,
  };
}

export default async function connectGenerator(
  tree: Tree,
  options: ConnectGeneratorSchema,
) {
  const { consumer, generated, targets } = options;
  const graph = await createProjectGraphAsync();
  const config = project(graph, generated, 'generated');
  const { codegenTargetName } = readOpenApiGoPluginOptions(
    readNxJson(tree) ?? {},
  );
  if (config.targets?.[codegenTargetName]?.executor !== codegenExecutor) {
    throw new Error(
      `Project "${generated}" must declare an inferred OpenAPI Go ${codegenTargetName} target. Check its openapi-go.json and the plugin registration.`,
    );
  }
  const { outputFile, outputDirectory, manifest } = readGeneratedProject(
    tree.root,
    config.root,
  );
  planConnection(
    tree,
    graph,
    consumer,
    {
      name: generated,
      outputFile,
      outputDirectory,
      contract: manifest.contract,
    },
    targets,
  )();
}

export function planConnection(
  tree: Tree,
  graph: ProjectGraph,
  consumer: string,
  generated: GeneratedOutput,
  targets?: string,
): () => void {
  const data = project(graph, consumer, 'consumer');
  if (targets !== undefined && typeof targets !== 'string') {
    throw new Error(
      '--targets must be a comma-separated list of consumer targets.',
    );
  }
  const targetNames = [
    ...new Set((targets ?? 'build,test').split(',').map((name) => name.trim())),
  ];
  for (const name of targetNames) {
    if (!name || !Object.hasOwn(data.targets ?? {}, name)) {
      throw new Error(
        `Consumer "${consumer}" has no target "${name}". Specify existing targets with --targets.`,
      );
    }
  }
  if (
    hasPath(graph, generated.name, consumer) ||
    hasPath(graph, generated.contract, consumer)
  ) {
    throw new Error(
      `Connecting "${consumer}" to "${generated.name}" would create a project dependency cycle.`,
    );
  }
  if (data.implicitDependencies?.includes(`!${generated.name}`)) {
    throw new Error(
      `Consumer "${consumer}" explicitly excludes "${generated.name}" in implicitDependencies. Remove that exclusion before connecting.`,
    );
  }

  const { codegenTargetName } = readOpenApiGoPluginOptions(
    readNxJson(tree) ?? {},
  );
  const dependsOn = connectionDependency(generated.name, codegenTargetName);
  const outputGlob = literalGlob(generated.outputFile);
  const input = { dependentTasksOutputFiles: outputGlob };
  const file = editConfiguration(tree, consumer, data);
  const next = { ...file.config };
  const updates: Record<string, TargetConfiguration> = Object.create(null);
  const connections = [...readConnections(file.config)];

  for (const name of targetNames) {
    const own = Object.hasOwn(file.config.targets ?? {}, name)
      ? file.config.targets?.[name]
      : undefined;
    const effective = data.targets?.[name];
    const index = connections.findIndex(
      (connection) =>
        connection.target === name && connection.generated === generated.name,
    );
    const previous = connections[index];
    const conflict = (field: string, value: unknown): never => {
      throw new Error(
        `Cannot safely reconnect "${consumer}:${name}" to "${generated.name}". Review the old ${field} entry ${JSON.stringify(value)}, remove it if obsolete, then rerun connect.`,
      );
    };
    if (!previous) {
      const explicitLinks = [
        ...(own?.dependsOn ?? []),
        ...(effective?.dependsOn ?? []),
      ].filter(
        (entry) =>
          typeof entry === 'object' &&
          isDeepStrictEqual(
            entry,
            connectionDependency(generated.name, entry.target),
          ),
      );
      for (const entry of explicitLinks) {
        if (
          typeof entry !== 'string' &&
          entry.target !== codegenTargetName &&
          !Object.hasOwn(
            graph.nodes[generated.name]?.data.targets ?? {},
            entry.target,
          )
        )
          conflict('dependsOn', entry);
      }
      if (explicitLinks.length) {
        const prefix = `${literalGlob(generated.outputDirectory)}/`;
        for (const entry of [
          ...(own?.inputs ?? []),
          ...(effective?.inputs ?? []),
        ]) {
          if (
            typeof entry !== 'object' ||
            !('dependentTasksOutputFiles' in entry)
          )
            continue;
          const path = entry.dependentTasksOutputFiles;
          if (
            path !== outputGlob &&
            path.startsWith(prefix) &&
            path.endsWith('.go') &&
            !/[*?]/.test(path)
          )
            conflict('inputs', entry);
        }
      }
    }
    const oldDependency =
      previous && connectionDependency(generated.name, previous.codegen);
    const oldInput = previous && { dependentTasksOutputFiles: previous.output };
    const dependencies = mergeEntry(
      own?.dependsOn,
      effective?.dependsOn,
      ['...'],
      dependsOn,
      oldDependency && { entry: oldDependency, owned: previous.ownsDependency },
      () => conflict('dependsOn', oldDependency),
    );
    // An unspecified Nx input list hashes the default inputs of the consumer and its dependencies.
    const inputs = mergeEntry(
      own?.inputs,
      effective?.inputs,
      ['default', '^default'],
      input,
      oldInput && { entry: oldInput, owned: previous.ownsInput },
      () => conflict('inputs', oldInput),
    );
    if (
      dependencies.entries !== own?.dependsOn ||
      inputs.entries !== own?.inputs
    ) {
      updates[name] = {
        ...own,
        dependsOn: dependencies.entries,
        inputs: inputs.entries,
      };
    }
    const connection: ConsumerConnection = {
      generated: generated.name,
      target: name,
      codegen: codegenTargetName,
      output: outputGlob,
      ownsDependency: dependencies.owned,
      ownsInput: inputs.owned,
    };
    if (index === -1) connections.push(connection);
    else connections[index] = connection;
  }
  next.metadata = {
    ...file.config.metadata,
    openapiGoConnections: connections,
  };

  if (Object.keys(updates).length) {
    next.targets = { ...file.config.targets, ...updates };
  }

  // Nx already models static or implicit consumer edges when it can infer or resolve them.
  if (
    !(graph.dependencies[consumer] ?? []).some(
      (edge) => edge.target === generated.name,
    )
  ) {
    const existing = next.implicitDependencies ?? [];
    if (!existing.includes(generated.name))
      next.implicitDependencies = [...existing, generated.name];
  }
  if (isDeepStrictEqual(file.config, next)) return () => undefined;
  assertGeneratorFilesVisible(tree, [file.path]);
  return () => file.write(next);
}
