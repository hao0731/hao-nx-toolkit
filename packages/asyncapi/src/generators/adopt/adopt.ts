import {
  addProjectConfiguration,
  getProjects,
  readJson,
  readNxJson,
  writeJson,
  type ProjectConfiguration,
  type Tree,
} from '@nx/devkit';
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  assertContractTargetAvailable,
  contractTargets,
} from '../../config/contract-targets';
import {
  asyncapiPlugin,
  parseAsyncApiPluginOptions,
  readAsyncApiPluginOptions,
} from '../../config/plugin';
import { preflightContractDefaults } from '../../config/target-defaults';
import { parseYamlConfig } from '../../config/yaml';
import {
  checkLocation,
  projectName,
  relativePath,
  validateContractFilePath,
} from '../paths';
import { discoverContractFiles } from '../../config/files';
import { effectiveWorkspaceGraph, preflightBundle } from '../output-preflight';
import { validateAdoption } from './preflight';
import { validateProjectWrites } from '../prospective-graph';
import { projectTags } from '../tags';

export interface AdoptOptions {
  name?: string;
  project?: string;
  tags?: string;
  directory?: string;
  entry: string;
  ruleset?: string;
}

export default async function adopt(tree: Tree, options: AdoptOptions) {
  if (options.project && options.name && options.project !== options.name) {
    throw new Error(
      'Use either --project for an existing Nx project or --name with --directory.',
    );
  }
  const name = projectName(options.project ?? options.name ?? '');
  const projects = getProjects(tree);
  const graph = await effectiveWorkspaceGraph(tree);
  const inferred = graph?.nodes[name]?.data;
  const existing = inferred ?? projects.get(name);
  if (options.project && !existing)
    throw new Error(`Project "${name}" does not exist.`);
  const root = relativePath(
    options.directory ?? existing?.root ?? '',
    'directory',
  );
  if (existing && existing.root !== root) {
    throw new Error(`Project "${name}" already exists at "${existing.root}".`);
  }
  const occupant = [...projects].find(
    ([key, project]) => key !== name && project.root === root,
  );
  if (occupant)
    throw new Error(
      `Directory "${root}" already contains project "${occupant[0]}".`,
    );

  const projectFile = posix.join(root, 'project.json');
  const packageFile = posix.join(root, 'package.json');
  for (const path of [projectFile, packageFile]) checkLocation(tree, path);
  const manifest = tree.isFile(packageFile)
    ? readJson(tree, packageFile)
    : undefined;
  const project: Partial<ProjectConfiguration> | undefined = tree.isFile(
    projectFile,
  )
    ? readJson(tree, projectFile)
    : undefined;
  const packageMetadata = manifest?.nx?.metadata?.asyncapi;
  if (
    packageMetadata !== undefined &&
    project?.metadata?.asyncapi !== undefined
  ) {
    throw new Error(
      `Project "${name}" declares metadata.asyncapi in both project.json and package.json. Keep one declaration before adopting.`,
    );
  }
  const usePackage =
    !!manifest &&
    (packageMetadata !== undefined || (projects.has(name) && !project));
  const file = usePackage ? packageFile : projectFile;
  if (!tree.isFile(file) && tree.children(file).length)
    throw new Error(`Configuration path "${file}" is a directory.`);
  const config: Partial<ProjectConfiguration> = usePackage
    ? (manifest.nx ?? {})
    : (project ?? {});

  const nx = readNxJson(tree) ?? {};
  const registered = nx.plugins?.some(
    (registration) =>
      (typeof registration === 'string'
        ? registration
        : registration.plugin) === asyncapiPlugin,
  );
  const targetOptions = registered
    ? readAsyncApiPluginOptions(nx)
    : parseAsyncApiPluginOptions();
  for (const [target, kind] of contractTargets(targetOptions)) {
    const executor = assertContractTargetAvailable(
      file,
      target,
      kind,
      project,
      manifest,
    );
    const effective = inferred?.targets?.[target];
    if (
      effective?.command ||
      (effective?.executor && effective.executor !== executor)
    ) {
      throw new Error(
        `${file}: target "${target}" already has a different executor. Set ${kind}TargetName in nx.json.`,
      );
    }
  }
  const newProject = !tree.isFile(file);
  const tagOptions = !existing && newProject ? projectTags(options.tags) : {};
  const tags = existing?.tags ?? config.tags ?? tagOptions.tags;
  // getProjects intentionally excludes the tags Nx derives from package.json.
  // Include them when evaluating defaults against the prospective graph node.
  const inferredTags = manifest
    ? [
        manifest.private ? 'npm:private' : 'npm:public',
        ...(Array.isArray(manifest.keywords)
          ? manifest.keywords.map((keyword: string) => 'npm:' + keyword)
          : []),
      ]
    : [];
  preflightContractDefaults(
    nx,
    {
      name,
      root,
      tags: [
        ...(tags ?? []),
        ...(manifest?.nx?.tags ?? []),
        ...(project?.tags ?? []),
        ...inferredTags,
      ],
    },
    targetOptions,
    [manifest?.nx?.targets, project?.targets],
  );

  const entry = validateContractFilePath(options.entry);
  const previous = config.metadata?.asyncapi ?? existing?.metadata?.asyncapi;
  const ruleset = options.ruleset ?? previous?.ruleset;
  const settings = {
    ...previous,
    entry,
    ...(ruleset === undefined
      ? {}
      : { ruleset: relativePath(ruleset, 'ruleset') }),
  };
  if (
    previous &&
    (previous.entry !== settings.entry || previous.ruleset !== settings.ruleset)
  ) {
    throw new Error(
      `Project "${name}" already declares different metadata.asyncapi paths.`,
    );
  }

  if (settings.ruleset) {
    const rulesPath = posix.join(root, settings.ruleset);
    checkLocation(tree, rulesPath);
    if (
      rulesPath === posix.join(root, entry) ||
      rulesPath === projectFile ||
      rulesPath === packageFile
    ) {
      throw new Error(
        'Choose a ruleset separate from the entry and project manifests.',
      );
    }
    const contents = tree.read(rulesPath, 'utf8');
    if (contents === null)
      throw new Error(`Ruleset "${rulesPath}" must be an existing local file.`);
    parseYamlConfig(contents, rulesPath);
  }
  const { files } = discoverContractFiles(root, settings, (path) => {
    checkLocation(tree, path);
    return tree.read(path, 'utf8');
  });
  await preflightBundle(tree, projects, name, root, targetOptions, files, {
    graph,
  });
  await validateAdoption(tree, posix.join(root, entry));

  const metadata = { ...config.metadata, asyncapi: settings };
  if (isDeepStrictEqual(config.metadata, metadata)) return;
  const next = { ...config, metadata };
  const created = {
    root,
    ...(!existing ? { projectType: 'library' as const, ...tagOptions } : {}),
    metadata,
  };
  await validateProjectWrites(
    tree,
    name,
    root,
    registered
      ? contractTargets(targetOptions).map(([target, kind]) => [
          target,
          asyncapiPlugin + ':' + kind,
        ])
      : [],
    (candidate) => {
      if (newProject) addProjectConfiguration(candidate, name, created);
      else
        writeJson(
          candidate,
          file,
          usePackage ? { ...manifest, nx: next } : next,
        );
    },
  );
}
