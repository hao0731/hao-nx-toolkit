import type { CreateDependencies } from '@nx/devkit';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { posix, relative, sep } from 'node:path';
import { parse } from 'yaml';
import { references } from '../baseline/references';
import {
  normalizeRelativePath,
  parseOpenApiContractMetadata,
  resolveWorkspacePath,
} from '../config';
import { readOpenApiPluginOptions } from '../devkit';
import { sourceInputs } from './create-nodes';

const lintExecutor = '@hao-nx-toolkit/openapi:lint';
const bundleExecutor = '@hao-nx-toolkit/openapi:bundle';
const breakingExecutor = '@hao-nx-toolkit/openapi:breaking';
const managedExecutors = new Set([
  lintExecutor,
  bundleExecutor,
  breakingExecutor,
]);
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

function readYaml(path: string, file: string): unknown {
  try {
    return parse(readFileSync(path, 'utf8'), { merge: true });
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

export const createDependencies: CreateDependencies = (_, context) => {
  const { fileMap, projects, workspaceRoot, nxJsonConfiguration } = context;
  const coreConfigured = nxJsonConfiguration.plugins?.some(
    (registration) =>
      (typeof registration === 'string'
        ? registration
        : registration.plugin) === '@hao-nx-toolkit/openapi',
  );
  const options = coreConfigured
    ? readOpenApiPluginOptions(nxJsonConfiguration)
    : undefined;
  const owners = new Map<string, string>();
  for (const [name, files] of Object.entries(fileMap.projectFileMap)) {
    for (const { file } of files) owners.set(file, name);
  }
  const canonicalWorkspace = realpathSync(workspaceRoot);

  for (const [name, project] of Object.entries(projects)) {
    if (
      !project.metadata?.openapi ||
      !Object.values(project.targets ?? {}).some(
        ({ executor }) =>
          executor !== undefined && managedExecutors.has(executor),
      )
    )
      continue;
    if (options) {
      for (const [setting, executor] of [
        ['lintTargetName', lintExecutor],
        ['bundleTargetName', bundleExecutor],
        ['breakingTargetName', breakingExecutor],
      ] as const) {
        const targetName = options[setting];
        const target = project.targets?.[targetName];
        if (target?.executor !== executor) {
          throw new Error(
            `${project.root}: OpenAPI project "${name}:${targetName}" must use ${executor}. Remove the conflicting target or choose a different ${setting} in nx.json.`,
          );
        }
        if (executor === breakingExecutor && target.cache === true) {
          throw new Error(
            `${project.root}: OpenAPI project "${name}:${targetName}" must not be cached. Remove cache: true so each run can resolve the current baseline.`,
          );
        }
      }
    }
    const openapi = parseOpenApiContractMetadata(
      project.metadata.openapi,
      `Project "${name}"`,
    );
    for (const [targetName, target] of Object.entries(project.targets ?? {})) {
      if (
        !target.cache ||
        (target.executor !== lintExecutor && target.executor !== bundleExecutor)
      )
        continue;
      const required = sourceInputs(
        openapi.additionalInputs,
        `Project "${name}"`,
      );
      const inputs = new Set(
        target.inputs?.map((input) => JSON.stringify(input)),
      );
      const hasExclusions = target.inputs?.some(
        (input) =>
          (typeof input === 'string' && input.startsWith('!')) ||
          (typeof input === 'object' &&
            'fileset' in input &&
            input.fileset.startsWith('!')),
      );
      if (
        hasExclusions ||
        required.some((input) => !inputs.has(JSON.stringify(input)))
      ) {
        throw new Error(
          `${name}:${targetName} inputs must retain the inferred OpenAPI source filesets and tool inputs. Remove the inputs override or set cache to false.`,
        );
      }
    }
    const allowedProjects = new Set([
      name,
      ...(project.implicitDependencies ?? []),
    ]);
    const specFiles = new Set<string>();
    const configFiles = new Set<string>();
    checkSpec(posix.join(project.root, openapi.entry));
    checkConfig(posix.join(project.root, openapi.redoclyConfig));

    function checkFile(file: string, source: string): string {
      const path = resolveWorkspacePath(workspaceRoot, file, `${source} input`);
      const owner = owners.get(file);
      if (owner === undefined) {
        throw new Error(
          `${source}: OpenAPI input "${file}" cannot be tracked by Nx. Use an existing file assigned to an Nx project and check .gitignore and .nxignore.`,
        );
      }
      if (!allowedProjects.has(owner)) {
        throw new Error(
          `${source}: OpenAPI input "${file}" belongs to "${owner}". Set implicitDependencies of project "${name}" to include "${owner}".`,
        );
      }
      if (
        !statSync(path).isFile() ||
        relative(canonicalWorkspace, realpathSync(path))
          .split(sep)
          .join('/') !== file
      ) {
        throw new Error(
          `${source}: OpenAPI input "${file}" must be a regular file addressed by its tracked path.`,
        );
      }
      return path;
    }

    function checkSpec(file: string, source = file): void {
      if (specFiles.has(file)) return;
      const path = checkFile(file, source);
      specFiles.add(file);
      const document = readYaml(path, file);
      for (const reference of references(document)) {
        if (!reference.startsWith('#')) {
          checkSpec(referencePath(file, reference), file);
        }
      }
    }

    function checkConfig(file: string, source = file): void {
      if (configFiles.has(file)) return;
      const path = checkFile(file, source);
      configFiles.add(file);
      const config = object(readYaml(path, file));
      const ignore = referencePath(file, '.redocly.lint-ignore.yaml');
      if (existsSync(resolveWorkspacePath(workspaceRoot, ignore, file))) {
        checkFile(ignore, file);
      }
      for (const reference of references(config)) {
        if (!reference.startsWith('#')) {
          checkConfig(referencePath(file, reference), file);
        }
      }
      const plugins = list(config.plugins);
      const automatic = implicitPlugins.find((candidate) =>
        existsSync(
          resolveWorkspacePath(
            workspaceRoot,
            referencePath(file, candidate),
            file,
          ),
        ),
      );
      if (automatic) plugins.push(automatic);
      for (const plugin of plugins) {
        const target = referencePath(file, plugin);
        if (
          !plugin.startsWith('.') &&
          !existsSync(resolveWorkspacePath(workspaceRoot, target, file)) &&
          Object.hasOwn(context.externalNodes ?? {}, `npm:${plugin}`)
        )
          continue;
        checkFile(target, file);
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
  // Nx supplies the cross-project edges from implicitDependencies.
  return [];
};
