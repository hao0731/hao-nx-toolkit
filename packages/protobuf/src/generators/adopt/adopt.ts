import {
  addProjectConfiguration,
  getProjects,
  readJson,
  readNxJson,
  writeJson,
  type ProjectConfiguration,
  type Tree,
} from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { readBufWorkspace } from '../../config/workspace';
import { resolveBuf } from '../../tools/buf';
import {
  checkLocation,
  checkProjectName,
  projectAt,
  relativePath,
} from '../locations';
import type { PackageProject } from '../../config/plugin';
import {
  assertProspectiveContract,
  effectiveWorkspaceGraph,
  preflightContract,
} from '../contract/preflight';
import {
  candidateProject,
  validateProspectiveProject,
} from '../prospective-graph';
import type { AdoptOptions } from './schema';
import { projectTags } from '../tags';

export function validateSources(
  tree: Tree,
  root: string,
  modulePath: string,
  hasDependencies: boolean,
): void {
  const config = posix.join(root, 'buf.yaml');
  const lock = posix.join(root, 'buf.lock');
  checkLocation(tree, lock);
  if (hasDependencies && !tree.isFile(lock)) {
    throw new Error(
      `Missing ${lock}. Run buf dep update and review the lockfile before adopting.`,
    );
  }
  const buf = resolveBuf(tree.root);
  const work = mkdtempSync(join(tmpdir(), 'protobuf-adopt-'));
  try {
    function copy(path: string): void {
      checkLocation(tree, path);
      const output = join(work, posix.relative(root, path));
      mkdirSync(dirname(output), { recursive: true });
      const data = tree.read(path);
      if (data === null)
        throw new Error(`Missing "${path}" while preparing Buf inputs.`);
      writeFileSync(output, data);
    }
    function collect(directory: string): void {
      checkLocation(tree, directory);
      if (tree.isFile(directory))
        throw new Error(`Expected module directory at "${directory}".`);
      for (const child of tree.children(directory)) {
        if (child === 'node_modules' || child === '.git' || child === '.nx')
          continue;
        const path = posix.join(directory, child);
        checkLocation(tree, path);
        if (!tree.isFile(path)) collect(path);
        else if (child.endsWith('.proto')) copy(path);
      }
    }
    copy(config);
    if (tree.isFile(lock)) copy(lock);
    collect(posix.join(root, modulePath));
    const imageDirectory = join(work, '.nx');
    mkdirSync(imageDirectory);
    const image = join(imageDirectory, 'schema.json');
    try {
      execFileSync(buf.executable, [...buf.args, 'build', '-o', image], {
        cwd: work,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60_000,
      });
    } catch (error) {
      const diagnostic = (error as { stderr?: string }).stderr?.trim();
      throw new Error(
        `Buf could not compile "${root}": ${diagnostic || String(error)}`,
        { cause: error },
      );
    }
    const schema: {
      file: {
        name: string;
        syntax?: string;
        bufExtension?: { isImport?: boolean };
      }[];
    } = JSON.parse(readFileSync(image, 'utf8'));
    const unsupported = schema.file.find(
      (file) => !file.bufExtension?.isImport && file.syntax !== 'proto3',
    );
    if (unsupported)
      throw new Error(
        `Only proto3 sources are supported. Migrate "${unsupported.name}" before adopting.`,
      );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export default async function adoptGenerator(
  tree: Tree,
  options: AdoptOptions,
): Promise<void> {
  const { project, name = project } = options;
  if (
    !name ||
    (project && (options.directory !== undefined || options.name !== undefined))
  ) {
    throw new Error('Supply --project or both --name and --directory.');
  }
  checkProjectName(name);
  const graph = await effectiveWorkspaceGraph(tree);
  const directory = project
    ? (graph?.nodes[project]?.data.root ?? getProjects(tree).get(project)?.root)
    : options.directory;
  if (!directory)
    throw new Error(
      project
        ? `Unknown Nx project "${project}".`
        : 'Supply --directory for the existing Buf workspace.',
    );
  const root = relativePath(directory, '--directory');
  if (root === '.')
    throw new Error(
      'The Nx workspace root cannot be adopted as a contract. Use a separate contract project.',
    );
  const config = 'buf.yaml';
  const configPath = posix.join(root, config);
  const projectFile = posix.join(root, 'project.json');
  const packageFile = posix.join(root, 'package.json');
  for (const path of [configPath, projectFile, packageFile])
    checkLocation(tree, path);
  const source = tree.read(configPath, 'utf8');
  if (!source)
    throw new Error(
      `Expected an existing Buf workspace config at "${configPath}".`,
    );
  const { modulePath, hasDependencies } = readBufWorkspace(source, configPath);
  const existing = projectAt(tree, name, root, graph);
  const projectConfig: Partial<ProjectConfiguration> = tree.isFile(projectFile)
    ? readJson<ProjectConfiguration>(tree, projectFile)
    : {};
  const manifest = tree.isFile(packageFile)
    ? readJson<PackageProject>(tree, packageFile)
    : {};
  if (
    projectConfig.metadata?.protobuf !== undefined &&
    manifest.nx?.metadata?.protobuf !== undefined
  ) {
    throw new Error(`Declare metadata.protobuf only once at "${root}".`);
  }
  const usePackage =
    tree.isFile(packageFile) &&
    (!tree.exists(projectFile) ||
      manifest.nx?.metadata?.protobuf !== undefined);
  const file = usePackage ? packageFile : projectFile;
  if (tree.exists(file) && !tree.isFile(file))
    throw new Error(`Cannot update "${file}" because it is a directory.`);
  const current: Partial<ProjectConfiguration> = usePackage
    ? (manifest.nx ?? {})
    : projectConfig;
  const declaredName = current.name ?? manifest?.name;
  if (declaredName !== undefined && declaredName !== name) {
    throw new Error(
      `Directory "${root}" already contains project "${declaredName}".`,
    );
  }
  const previous = current.metadata?.protobuf;
  if (previous !== undefined && previous?.config !== config) {
    throw new Error(`Conflicting metadata.protobuf in "${file}".`);
  }
  const npmTags =
    existing && tree.isFile(packageFile)
      ? [
          manifest.private ? 'npm:private' : 'npm:public',
          ...(manifest.keywords ?? []).map((keyword) => 'npm:' + keyword),
        ]
      : [];
  const tagOptions =
    !existing && !tree.isFile(file) ? projectTags(options.tags) : {};
  await preflightContract(
    tree,
    file,
    root,
    name,
    { ...projectConfig, ...tagOptions },
    manifest,
    npmTags,
    { graph },
  );
  validateSources(tree, root, modulePath, hasDependencies);
  if (previous?.config === config) return;

  const metadata = { ...current.metadata, protobuf: { config } };
  const type = !existing ? { projectType: 'library' as const } : {};
  const created = { root, ...type, ...tagOptions, metadata };
  const configuration = usePackage
    ? {
        ...manifest,
        nx: {
          ...current,
          ...(existing?.projectType
            ? { projectType: existing.projectType }
            : {}),
          metadata,
        },
      }
    : tree.isFile(file)
      ? { ...current, metadata }
      : created;
  if (graph) {
    const nx = readNxJson(tree) ?? {};
    await validateProspectiveProject(
      tree,
      usePackage || tree.isFile(file)
        ? { [file]: JSON.stringify(configuration) }
        : candidateProject(tree, name, created),
      name,
      root,
      (resolved) => {
        assertProspectiveContract(nx, file, name, resolved);
        if (
          existing?.projectType &&
          resolved.projectType !== existing.projectType
        )
          throw new Error('Adoption must preserve the project type.');
      },
    );
  }
  if (usePackage || tree.isFile(file)) writeJson(tree, file, configuration);
  else addProjectConfiguration(tree, name, created);
}
