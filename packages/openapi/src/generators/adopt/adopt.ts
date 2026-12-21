import {
  addProjectConfiguration,
  createProjectGraphAsync,
  getProjects,
  readJson,
  readNxJson,
  writeJson,
  type ProjectConfiguration,
  type Tree,
} from '@nx/devkit';
import { existsSync, lstatSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readOpenApi } from '../../baseline/artifact';
import {
  normalizeRelativePath,
  parseOpenApiContractMetadata,
  resolveWorkspacePath,
} from '../../config';
import { readOpenApiPluginOptions } from '../../devkit';
import { validateContractBundle } from '../preflight';
import type { AdoptGeneratorSchema } from './schema';
import { projectTags } from '../tags';

const defaultConfig = 'extends:\n  - recommended\n';

function checkPath(tree: Tree, path: string) {
  if (!existsSync(tree.root)) return;
  resolveWorkspacePath(tree.root, path, path);
  for (let segment = path; segment !== '.'; segment = posix.dirname(segment)) {
    if (
      lstatSync(join(tree.root, segment), {
        throwIfNoEntry: false,
      })?.isSymbolicLink()
    ) {
      throw new Error(
        `Cannot adopt through symbolic link "${segment}". Use a path inside the workspace without symbolic links.`,
      );
    }
  }
}

export default async function adoptGenerator(
  tree: Tree,
  options: AdoptGeneratorSchema,
) {
  const { name } = options;
  if (
    typeof name !== 'string' ||
    !/^(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)
  ) {
    throw new Error('Choose a valid Nx project name with --name.');
  }
  const root = normalizeRelativePath(options.directory, '--directory');
  const nxOptions = readOpenApiPluginOptions(readNxJson(tree) ?? {});
  const entry = normalizeRelativePath(options.entry, '--entry');
  const entryFile = posix.join(root, entry);
  checkPath(tree, entryFile);
  const document = tree.read(entryFile);
  if (!document)
    throw new Error(
      `Spec "${entryFile}" does not exist. Set --entry to a YAML or JSON file relative to --directory.`,
    );
  try {
    readOpenApi(document);
  } catch (cause) {
    throw new Error(
      `Cannot adopt "${entryFile}". Choose a valid OpenAPI 3 YAML or JSON document.`,
      { cause },
    );
  }

  const projectFile = posix.join(root, 'project.json');
  const packageFile = posix.join(root, 'package.json');
  const graph = await createProjectGraphAsync();
  const projects = new Map(
    Object.entries(graph.nodes).map(([key, node]) => [key, node.data]),
  );
  for (const [key, project] of getProjects(tree)) {
    if (!projects.has(key)) projects.set(key, project);
  }
  for (const [key, project] of projects) {
    if (key === name && project.root !== root) {
      throw new Error(
        `Project "${name}" already exists at "${project.root}". Choose another --name.`,
      );
    }
    if (key !== name && project.root === root) {
      throw new Error(
        `Directory "${root}" is used by project "${key}". Use --name=${key} or choose another --directory.`,
      );
    }
  }
  const existing = projects.get(name);
  const manifest = tree.isFile(packageFile)
    ? readJson(tree, packageFile)
    : undefined;
  const usePackage =
    !tree.exists(projectFile) &&
    !!manifest &&
    (existing?.metadata?.js?.packageName === manifest.name ||
      manifest.nx?.metadata?.openapi !== undefined) &&
    !!existing;
  const file = usePackage ? packageFile : projectFile;
  checkPath(tree, file);
  if (tree.exists(file) && !tree.isFile(file)) {
    throw new Error(
      `Cannot update "${file}" because it is a directory. Choose another --directory.`,
    );
  }
  const config: Partial<ProjectConfiguration> = usePackage
    ? (manifest.nx ?? {})
    : tree.isFile(file)
      ? readJson(tree, file)
      : {};
  const authored = config.metadata?.openapi ?? existing?.metadata?.openapi;
  const previous =
    authored === undefined
      ? undefined
      : parseOpenApiContractMetadata(authored, file);
  const usual = ['redocly.yaml', 'redocly.yml'].filter((candidate) =>
    tree.exists(posix.join(root, candidate)),
  );
  if (!options.redoclyConfig && !previous && usual.length > 1) {
    throw new Error(
      `Multiple Redocly configs in "${root}". Select one using --redoclyConfig.`,
    );
  }
  const { redoclyConfig } = parseOpenApiContractMetadata(
    {
      entry,
      redoclyConfig:
        options.redoclyConfig ?? previous?.redoclyConfig ?? usual[0],
    },
    file,
  );
  if (
    previous &&
    (previous.entry !== entry || previous.redoclyConfig !== redoclyConfig)
  ) {
    throw new Error(
      `Project "${name}" has different metadata.openapi paths. Use the existing paths or update "${file}" explicitly.`,
    );
  }
  const configFile = posix.join(root, redoclyConfig);
  checkPath(tree, configFile);
  if (
    configFile === entryFile ||
    configFile === projectFile ||
    configFile === packageFile
  ) {
    throw new Error(
      'Choose a Redocly configuration separate from the entry and project manifests.',
    );
  }
  if (
    !tree.isFile(configFile) &&
    (tree.exists(configFile) || options.redoclyConfig !== undefined || previous)
  ) {
    throw new Error(
      `Redocly config "${configFile}" must be an existing file. Check --redoclyConfig or provide the project configuration.`,
    );
  }
  for (const [option, target, executor] of [
    ['lintTargetName', nxOptions.lintTargetName, 'lint'],
    ['bundleTargetName', nxOptions.bundleTargetName, 'bundle'],
    ['breakingTargetName', nxOptions.breakingTargetName, 'breaking'],
  ]) {
    const definition = existing?.targets?.[target] ?? config.targets?.[target];
    const script =
      Object.hasOwn(manifest?.scripts ?? {}, target) &&
      (manifest.nx?.includedScripts?.includes(target) ?? true);
    if (
      script ||
      definition?.command ||
      (definition?.executor &&
        definition.executor !== `@hao-nx-toolkit/openapi:${executor}`) ||
      (executor === 'breaking' && definition?.cache === true)
    ) {
      throw new Error(
        `Project "${name}" already uses a conflicting target "${target}". Set ${option} in nx.json to a name that is available.`,
      );
    }
  }
  const metadata = {
    ...config.metadata,
    openapi: { ...authored, entry, redoclyConfig },
  };
  const plannedSources = new Map<string, string>();
  if (!tree.isFile(configFile)) plannedSources.set(configFile, defaultConfig);
  await validateContractBundle(
    tree,
    nxOptions,
    projects,
    graph,
    name,
    {
      root,
      targets: existing?.targets ?? config.targets,
      implicitDependencies:
        existing?.implicitDependencies ?? config.implicitDependencies,
      metadata,
    },
    [file, ...plannedSources.keys()],
    { plannedSources },
  );
  if (!existing && !tree.isFile(file)) {
    addProjectConfiguration(tree, name, {
      root,
      projectType: 'library',
      ...projectTags(options.tags),
      metadata,
    });
  } else if (!isDeepStrictEqual(config.metadata, metadata)) {
    const next = {
      ...config,
      ...(!usePackage && !tree.isFile(file) ? { name } : {}),
      metadata,
    };
    writeJson(tree, file, usePackage ? { ...manifest, nx: next } : next);
  }
  for (const [path, contents] of plannedSources) tree.write(path, contents);
}
