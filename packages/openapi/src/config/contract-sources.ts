import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { posix, relative, sep } from 'node:path';
import { parse } from 'yaml';
import { references } from '../baseline/references';
import type { ResolvedOpenApiContractMetadata } from './metadata';
import { normalizeRelativePath, resolveWorkspacePath } from './paths';

const builtInPresets = new Set([
  'recommended',
  'recommended-strict',
  'minimal',
  'spec',
]);
const implicitPlugins = [
  '@theme/plugin.js',
  '@theme/plugin.cjs',
  '@theme/plugin.mjs',
];

function referencePath(source: string, reference: string): string {
  const target = reference.split('#', 1)[0];
  let path: string;
  try {
    path = decodeURIComponent(target).replaceAll('\\', '/');
  } catch {
    throw new Error(
      `${source}: Invalid OpenAPI reference "${reference}". Fix the path encoding.`,
    );
  }
  if (path.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(path)) {
    throw new Error(
      `${source}: OpenAPI reference "${reference}" is remote or absolute. Use a workspace-local file.`,
    );
  }
  return normalizeRelativePath(
    posix.join(posix.dirname(source), path),
    `${source} reference "${reference}"`,
  );
}

function list(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === 'string',
  );
}

function readYaml(read: () => string, file: string): unknown {
  try {
    return parse(read(), { merge: true });
  } catch (cause) {
    throw new Error(
      `${file}: Cannot read OpenAPI source. Fix the YAML or JSON syntax.`,
      { cause },
    );
  }
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function additionalInputFilesets(
  additional: string[],
  source: string,
): string[] {
  return [
    ...new Set(
      additional.map((input) => {
        const path = input.replaceAll('\\', '/');
        const relative = path.replace(
          /^\{(?:workspaceRoot|projectRoot)\}\//,
          '',
        );
        if (
          !relative ||
          /^[!^/]/.test(relative) ||
          relative.includes(':') ||
          relative.split('/').includes('..')
        ) {
          throw new Error(
            `${source} metadata.openapi.additionalInputs must contain positive filesets inside the workspace: "${input}".`,
          );
        }
        return path === relative ? `{projectRoot}/${path}` : path;
      }),
    ),
  ];
}

export function checkSourceOwner(
  file: string,
  source: string,
  owner: string | undefined,
  projectName: string,
  allowedProjects: ReadonlySet<string>,
): void {
  if (owner === undefined) {
    throw new Error(
      `${source}: OpenAPI input "${file}" cannot be tracked by Nx. Use an existing file assigned to an Nx project and check .gitignore and .nxignore.`,
    );
  }
  if (!allowedProjects.has(owner)) {
    throw new Error(
      `${source}: OpenAPI input "${file}" belongs to "${owner}". Set implicitDependencies of project "${projectName}" to include "${owner}".`,
    );
  }
}

export function checkTrackedSourcePath(
  file: string,
  source: string,
  path: string,
  canonicalWorkspace: string,
): void {
  if (
    !lstatSync(path, { throwIfNoEntry: false })?.isFile() ||
    relative(canonicalWorkspace, realpathSync(path)).split(sep).join('/') !==
      file
  ) {
    throw new Error(
      `${source}: OpenAPI input "${file}" must be a regular file addressed by its tracked path.`,
    );
  }
}

export interface OpenApiDocumentReference {
  readonly source: string;
  readonly reference: string;
}

export function visitContractDocuments(
  entry: string,
  checkFile: (file: string, source: string) => string,
  read: (file: string, path: string) => string,
  onReference?: (reference: OpenApiDocumentReference) => void,
  onError?: (cause: unknown, source: string) => void,
): (file: string, source?: string) => void {
  const visited = new Set<string>();

  function visit(file: string, source = file): void {
    if (visited.has(file)) return;
    const path = checkFile(file, source);
    visited.add(file);
    const document = readYaml(() => read(file, path), file);
    for (const reference of references(document)) {
      if (reference.startsWith('#')) continue;
      try {
        const target = referencePath(file, reference);
        onReference?.({ source: file, reference });
        visit(target, `${file} reference "${reference}"`);
      } catch (cause) {
        if (!onError) throw cause;
        onError(cause, file);
      }
    }
  }

  visit(entry);
  return visit;
}

export function visitContractSources(
  workspaceRoot: string,
  root: string,
  openapi: ResolvedOpenApiContractMetadata,
  checkFile: (file: string, source: string, kind: string) => string,
  isExternalPlugin: (plugin: string) => boolean,
  fileSystem = {
    read: (_file: string, path: string) => readFileSync(path, 'utf8'),
    exists: (file: string, source: string) =>
      existsSync(resolveWorkspacePath(workspaceRoot, file, source)),
  },
  onError?: (cause: unknown, source: string) => void,
): void {
  const configFiles = new Set<string>();
  const checkSpec = visitContractDocuments(
    posix.join(root, openapi.entry),
    (file, source) =>
      checkFile(file, source, 'entry or referenced specification'),
    fileSystem.read,
    undefined,
    onError,
  );
  checkConfig(posix.join(root, openapi.redoclyConfig));

  function checkConfig(file: string, source = file): void {
    if (configFiles.has(file)) return;
    const path = checkFile(file, source, 'Redocly config');
    configFiles.add(file);
    const config = object(readYaml(() => fileSystem.read(file, path), file));
    const ignore = referencePath(file, '.redocly.lint-ignore.yaml');
    if (fileSystem.exists(ignore, file)) {
      checkFile(ignore, file, 'Redocly lint ignore');
    }
    for (const reference of references(config)) {
      if (!reference.startsWith('#')) {
        checkConfig(referencePath(file, reference), file);
      }
    }
    const plugins = list(config.plugins);
    const automatic = implicitPlugins.find((candidate) =>
      fileSystem.exists(referencePath(file, candidate), file),
    );
    if (automatic) plugins.push(automatic);
    for (const plugin of plugins) {
      const target = referencePath(file, plugin);
      if (
        !plugin.startsWith('.') &&
        !fileSystem.exists(target, file) &&
        isExternalPlugin(plugin)
      )
        continue;
      checkFile(target, file, 'Redocly plugin');
    }
    const configurations = [
      config,
      ...Object.values(object(config.apis)).map(object),
    ];
    for (const options of configurations) {
      for (const preset of list(options.extends)) {
        // A namespace without a file path names a preset exported by a declared plugin.
        if (
          builtInPresets.has(preset) ||
          /^[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+$/.test(preset)
        ) {
          continue;
        }
        checkConfig(referencePath(file, preset), file);
      }
    }
    for (const api of configurations.slice(1)) {
      if (typeof api.root === 'string')
        checkSpec(referencePath(file, api.root), file);
    }
  }
}
