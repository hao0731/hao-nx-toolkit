import { existsSync, lstatSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  addProjectConfiguration,
  createProjectGraphAsync,
  getProjects,
  readJson,
  writeJson,
  type ProjectConfiguration,
  type ProjectGraph,
  type Tree,
} from '@nx/devkit';
import {
  assertGeneratorFilesVisible,
  normalizeRelativePath,
  parseOpenApiContractMetadata,
  resolveWorkspacePath,
} from '@hao-nx-toolkit/openapi/devkit';
import { parse, stringify } from 'yaml';
import { assertNoBundleOutputOverlap } from '../config/project';
import { assertSupportedOutputPath } from '../graph/paths';
import { planConnection } from './connect/connect';

const keywords = new Set(
  'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'.split(
    ' ',
  ),
);

export interface GeneratedProjectOptions {
  contract: string;
  name?: string;
  directory?: string;
  package?: string;
  tags?: string;
  outputDirectory?: string;
  consumer?: string;
  generatedMode?: 'committed' | 'ephemeral';
}

async function readContractEntry(
  tree: Tree,
  name: string,
  loadGraph?: () => Promise<ProjectGraph>,
): Promise<string> {
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error(
      'contract is required. Specify the name of an OpenAPI project.',
    );
  }
  let contract = getProjects(tree).get(name);
  if (!contract && loadGraph) {
    const graph = await loadGraph();
    contract = Object.hasOwn(graph.nodes, name)
      ? graph.nodes[name].data
      : undefined;
  }
  if (!contract) {
    throw new Error(
      `Contract "${name}" does not exist. Check the name with nx show projects.`,
    );
  }
  if (!contract.metadata?.openapi) {
    throw new Error(
      `Contract "${name}" is missing metadata.openapi. Register it with @hao-nx-toolkit/openapi:adopt.`,
    );
  }
  const { entry } = parseOpenApiContractMetadata(
    contract.metadata.openapi,
    `Contract "${name}"`,
  );
  return posix.join(contract.root, entry);
}

export async function scaffoldGeneratedProject(
  tree: Tree,
  options: GeneratedProjectOptions,
  role: 'server' | 'client' | 'models',
  generation: {
    generate: Record<string, boolean>;
    'output-options'?: { 'skip-prune': boolean };
  },
  validateContract?: (entry: string) => void,
): Promise<void> {
  let graph: Promise<ProjectGraph> | undefined;
  const loadGraph = () => (graph ??= createProjectGraphAsync());
  const hasWorkspace = existsSync(join(tree.root, 'nx.json'));
  const entry = await readContractEntry(
    tree,
    options.contract,
    hasWorkspace ? loadGraph : undefined,
  );
  validateContract?.(entry);
  const name = options.name ?? `${options.contract}-${role}-go`;
  if (
    typeof name !== 'string' ||
    !/^(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)
  ) {
    throw new Error(
      'name must be an Nx project name such as "shipping-server-go" or "@scope/shipping-server-go".',
    );
  }
  const generatedMode = options.generatedMode ?? 'committed';
  if (generatedMode !== 'committed' && generatedMode !== 'ephemeral') {
    throw new Error('generatedMode must be committed or ephemeral.');
  }
  if (
    options.package !== undefined &&
    (typeof options.package !== 'string' || !options.package.trim())
  ) {
    throw new Error('package must be a nonblank Go package name.');
  }
  if (options.tags !== undefined && typeof options.tags !== 'string') {
    throw new Error('tags must be a comma-separated string.');
  }
  const root = normalizeRelativePath(
    options.directory ?? `libs/generated/go/${name}`,
    'directory',
  );
  const outputDirectory = normalizeRelativePath(
    options.outputDirectory ?? 'generated',
    'outputDirectory',
  );
  const normalizedPackage = (options.package ?? name.split('/').at(-1) ?? name)
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_');
  const packageName =
    keywords.has(normalizedPackage) ||
    !/^[a-z_][a-z0-9_]*$/.test(normalizedPackage) ||
    normalizedPackage === '_'
      ? `pkg_${normalizedPackage}`
      : normalizedPackage;
  const config = 'oapi-codegen.yaml';
  const scaffoldFiles = [
    'project.json',
    'openapi-go.json',
    config,
    '.gitignore',
  ];
  if (scaffoldFiles.includes(outputDirectory.split('/')[0].toLowerCase())) {
    throw new Error(
      `outputDirectory "${outputDirectory}" conflicts with a scaffold file. Choose a dedicated output directory.`,
    );
  }
  const outputRoot = posix.join(root, outputDirectory);
  assertSupportedOutputPath(outputRoot);
  const manifestPath = `${root}/openapi-go.json`;
  const configPath = `${root}/${config}`;
  const manifest = {
    contract: options.contract,
    config,
    outputDirectory,
    generatedMode,
  };
  const native = {
    package: packageName,
    ...generation,
    output: `${outputDirectory}/${role}.gen.go`,
  };
  const connect = async () => {
    if (options.consumer === undefined) return undefined;
    return planConnection(tree, await loadGraph(), options.consumer, {
      name,
      outputFile: posix.join(root, native.output),
      outputDirectory: outputRoot,
      contract: options.contract,
    });
  };
  const tags = [
    ...new Set(
      (options.tags ?? '')
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];

  validateLocation(tree, root, 'directory');
  validateLocation(tree, outputRoot, 'outputDirectory');
  for (const file of [`${root}/project.json`, manifestPath, configPath]) {
    validateLocation(tree, file, file);
  }

  const ignorePath = `${root}/.gitignore`;
  const nextIgnore = () => {
    if (generatedMode !== 'ephemeral') return undefined;
    const current = tree.read(ignorePath, 'utf8') ?? '';
    const rule = `/${outputDirectory.replace(/[[\]]/g, '\\$&')}/`;
    if (current.split(/\r?\n/).includes(rule)) return undefined;
    const newline = current.includes('\r\n') ? '\r\n' : '\n';
    const separator = current && !current.endsWith('\n') ? newline : '';
    return current + separator + rule + newline;
  };
  if (generatedMode === 'ephemeral') {
    validateLocation(tree, ignorePath, ignorePath);
    if (tree.children(ignorePath).length > 0) {
      throw new Error(
        `"${ignorePath}" must be a file to ignore ephemeral output.`,
      );
    }
  }

  if (hasWorkspace) {
    assertNoBundleOutputOverlap(tree.root, outputRoot, await loadGraph(), {
      scaffoldFiles: [
        `${root}/project.json`,
        manifestPath,
        configPath,
        ...(generatedMode === 'ephemeral' ? [ignorePath] : []),
      ],
    });
  }

  const ignoreContents = nextIgnore();
  const plannedIgnore = ignoreContents === undefined ? [] : [ignorePath];
  const applyIgnore = () => {
    if (ignoreContents !== undefined) tree.write(ignorePath, ignoreContents);
  };

  const projects = getProjects(tree);
  const existing = projects.get(name);
  if (existing) {
    if (existing.root !== root) {
      throw new Error(
        `Project "${name}" already exists at "${existing.root}". Choose another --name.`,
      );
    }
    if (
      existing.projectType !== 'library' ||
      !tags.every((tag) => existing.tags?.includes(tag))
    ) {
      throw new Error(
        `Project "${name}" has conflicting projectType or tags. Edit its project configuration or choose another --name and --directory.`,
      );
    }
    assertMatchingFile(tree, manifestPath, manifest, readJson);
    assertMatchingFile(tree, configPath, native, (tree, path) =>
      parse(tree.read(path, 'utf-8') ?? ''),
    );
    assertGeneratorFilesVisible(tree, plannedIgnore);
    const applyConnection = await connect();
    applyIgnore();
    applyConnection?.();
    return;
  }

  const occupant = [...projects].find(
    ([, project]) => project.root.toLowerCase() === root.toLowerCase(),
  );
  if (occupant) {
    throw new Error(
      `Directory "${root}" already contains project "${occupant[0]}". Choose another --directory.`,
    );
  }
  for (const file of [`${root}/project.json`, manifestPath, configPath]) {
    if (tree.exists(file)) {
      throw new Error(
        `Cannot scaffold "${name}": "${file}" already exists. Choose another --directory.`,
      );
    }
  }

  validateOutputOwnership(tree, root, outputRoot, projects);
  if (tree.isFile(outputRoot) || tree.children(outputRoot).length > 0) {
    throw new Error(
      `outputDirectory "${outputRoot}" already contains files. Choose an empty directory for generated output.`,
    );
  }

  assertGeneratorFilesVisible(tree, [
    `${root}/project.json`,
    manifestPath,
    configPath,
    ...plannedIgnore,
  ]);
  const applyConnection = await connect();
  addProjectConfiguration(tree, name, {
    root,
    projectType: 'library',
    ...(tags.length ? { tags } : {}),
  });
  writeJson(tree, manifestPath, manifest);
  tree.write(configPath, stringify(native));
  applyIgnore();
  applyConnection?.();
}

function atOrBelow(path: string, directory: string): boolean {
  const child = path.toLowerCase();
  const ancestor = directory.toLowerCase();
  return child === ancestor || child.startsWith(`${ancestor}/`);
}

function validateOutputOwnership(
  tree: Tree,
  root: string,
  output: string,
  projects: Map<string, ProjectConfiguration>,
) {
  for (const [name, project] of projects) {
    if (atOrBelow(project.root, output)) {
      throw new Error(
        `Generated output "${output}" overlaps project "${name}" at "${project.root}". Choose another --outputDirectory.`,
      );
    }
    const marker = posix.join(project.root, 'openapi-go.json');
    if (atOrBelow(root, project.root) && tree.isFile(marker)) {
      const existing = readJson(tree, marker);
      const owned = posix.join(
        project.root,
        normalizeRelativePath(
          existing.outputDirectory,
          `${marker} outputDirectory`,
        ),
      );
      if (atOrBelow(root, owned) || atOrBelow(output, owned)) {
        throw new Error(
          `Generated output "${owned}" for "${name}" overlaps the requested project directory or output at "${root}". Choose another --directory or --outputDirectory.`,
        );
      }
    }
  }
}

function validateLocation(tree: Tree, path: string, label: string) {
  if (
    path
      .split('/')
      .some((part) => ['.git', 'node_modules'].includes(part.toLowerCase()))
  ) {
    throw new Error(`${label} must be outside .git and node_modules.`);
  }
  if (existsSync(tree.root)) {
    resolveWorkspacePath(tree.root, path, label);
  }
  for (let current = path; current !== '.'; current = posix.dirname(current)) {
    if (
      lstatSync(join(tree.root, current), {
        throwIfNoEntry: false,
      })?.isSymbolicLink()
    ) {
      throw new Error(
        `${label} traverses symbolic link "${current}". Choose a path owned by the generated project.`,
      );
    }
    if (current !== path && tree.isFile(current)) {
      throw new Error(
        `${label} is under existing file "${current}". Choose another directory.`,
      );
    }
  }
}

function assertMatchingFile(
  tree: Tree,
  path: string,
  expected: Record<string, unknown>,
  read: (tree: Tree, path: string) => unknown,
): void {
  if (!tree.isFile(path)) {
    throw new Error(
      `Existing project is missing "${path}". Choose another --name and --directory.`,
    );
  }
  const current = read(tree, path);
  const differingFields =
    typeof current === 'object' && current !== null
      ? [
          ...new Set([...Object.keys(expected), ...Object.keys(current)]),
        ].filter(
          (field) =>
            !isDeepStrictEqual(
              expected[field],
              (current as Record<string, unknown>)[field],
            ),
        )
      : Object.keys(expected);
  if (differingFields.length) {
    throw new Error(
      `"${path}" has conflicting fields: ${differingFields.join(', ')}. Edit the existing configuration or choose another --name and --directory.`,
    );
  }
}
