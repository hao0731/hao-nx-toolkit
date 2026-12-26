import type { NxJsonConfiguration, ProjectConfiguration } from '@nx/devkit';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { minimatch } from 'minimatch';
import { posix } from 'node:path';
import {
  assertContractInputs,
  isCachedContractExecutor,
  protobufPlugin,
} from './contract-inputs';
import { readRuntime } from './codegen';
import { relativePath } from '../generators/locations';

import { graphErrorPolicy } from '../diagnostics/graph';

const defaults = {
  lintTargetName: 'lint',
  formatCheckTargetName: 'format-check',
  formatTargetName: 'format',
  bundleTargetName: 'bundle',
  breakingTargetName: 'breaking',
  codegenTargetName: 'codegen',
  checkGeneratedTargetName: 'check-generated',
  checkDeletionsTargetName: 'check-deletions',
};

export function parseProtobufPluginOptions(raw?: unknown) {
  if (
    raw !== undefined &&
    (!raw || typeof raw !== 'object' || Array.isArray(raw))
  ) {
    throw new Error('Protobuf plugin options must be an object.');
  }
  const input = (raw ?? {}) as Record<string, unknown>;
  const runtime = readRuntime(input.runtime, 'Protobuf plugin');
  const targetNames = { ...defaults };
  for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
    const value = input[key] ?? defaults[key];
    if (typeof value !== 'string' || !/^[\w.-]+$/.test(value)) {
      throw new Error(`Invalid Protobuf ${key}: expected one Nx target name.`);
    }
    targetNames[key] = value;
  }
  if (
    new Set(Object.values(targetNames)).size !== Object.keys(defaults).length
  ) {
    throw new Error('Protobuf target names must be distinct.');
  }
  const directory = input.bundleDirectory ?? 'dist/contracts/protobuf';
  if (typeof directory !== 'string')
    throw new Error('Expected a Protobuf bundleDirectory path.');
  const bundleDirectory = relativePath(directory, 'Protobuf bundleDirectory');
  if (
    bundleDirectory === '.' ||
    bundleDirectory
      .split('/')
      .some((part) => ['.git', '.nx', 'node_modules'].includes(part))
  ) {
    throw new Error(
      'Choose a Protobuf bundleDirectory below the workspace outside reserved directories.',
    );
  }
  return {
    ...targetNames,
    bundleDirectory,
    runtime,
    onGraphError: graphErrorPolicy(input.onGraphError),
  };
}

export { protobufPlugin };

export function registrations(config: NxJsonConfiguration) {
  return (
    config.plugins?.filter(
      (entry) =>
        (typeof entry === 'string' ? entry : entry.plugin) === protobufPlugin,
    ) ?? []
  );
}

function matches(
  file: string,
  patterns: readonly string[] | undefined,
  fallback: boolean,
) {
  if (!patterns?.length) return fallback;
  let selected = patterns[0].startsWith('!');
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!');
    if (minimatch(file, negated ? pattern.slice(1) : pattern, { dot: true }))
      selected = !negated;
  }
  return selected;
}

export function scansManifest(
  entry: NonNullable<NxJsonConfiguration['plugins']>[number],
  file: string,
) {
  return (
    typeof entry === 'string' ||
    (matches(file, entry.include, true) && !matches(file, entry.exclude, false))
  );
}

export function registrationsForProjectManifest(
  config: NxJsonConfiguration,
  file: string,
) {
  const configured = registrations(config);
  const matching = configured.filter((entry) => scansManifest(entry, file));
  if (configured.length && !matching.length)
    throw new Error('The Protobuf plugin scope excludes "' + file + '".');
  return matching;
}

export function workspaceProtobufRegistration(
  nx: NxJsonConfiguration,
  root: string,
  files: readonly string[] = ['project.json'],
) {
  const selected = (nx.plugins ?? [])
    .map((entry, index) => ({ entry, index }))
    .filter(
      ({ entry }) =>
        (typeof entry === 'string' ? entry : entry.plugin) === protobufPlugin &&
        files.some((file) => scansManifest(entry, posix.join(root, file))),
    );
  if (selected.length > 1) {
    const locations = selected
      .map(({ index }) => `plugins[${index}]`)
      .join(', ');
    throw new Error(
      `Multiple Protobuf plugin registrations match "${root}" in nx.json ${locations}. Narrow the include and exclude patterns.`,
    );
  }
  return selected[0]?.entry;
}

export function workspaceCodegenRuntime(
  nx: NxJsonConfiguration,
  root: string,
  files?: readonly string[],
) {
  const entry = workspaceProtobufRegistration(nx, root, files);
  return typeof entry === 'object'
    ? parseProtobufPluginOptions(entry.options).runtime
    : undefined;
}

export function codegenProjectFiles(workspace: string, root: string) {
  return ['project.json', 'package.json'].filter((name) =>
    existsSync(join(workspace, root, name)),
  );
}

export interface PackageProject {
  name?: string;
  private?: boolean;
  keywords?: string[];
  scripts?: Record<string, string>;
  nx?: Partial<ProjectConfiguration> & { includedScripts?: string[] };
}

export function assertContractTargets(
  project: Partial<ProjectConfiguration>,
  manifest: PackageProject,
  options: ReturnType<typeof parseProtobufPluginOptions>,
  source: string,
) {
  const targets = {
    [options.lintTargetName]: 'lint',
    [options.formatCheckTargetName]: 'format-check',
    [options.formatTargetName]: 'format',
    [options.bundleTargetName]: 'bundle',
    [options.breakingTargetName]: 'breaking',
  };
  const scripts =
    manifest.nx?.includedScripts ?? Object.keys(manifest.scripts ?? {});
  for (const [name, executor] of Object.entries(targets)) {
    const packageTarget = manifest.nx?.targets?.[name];
    const existing = [project.targets?.[name], packageTarget];
    // Nx keeps the npm script executor when the target only configures caching or other options.
    const runsScript =
      scripts.includes(name) &&
      Object.hasOwn(manifest.scripts ?? {}, name) &&
      !packageTarget?.executor &&
      !packageTarget?.command;
    if (
      existing.some(
        (target) =>
          target?.command ||
          (target?.executor &&
            target.executor !== protobufPlugin + ':' + executor),
      ) ||
      runsScript
    ) {
      throw new Error(
        `${source}: rename Protobuf target "${name}" with the plugin TargetName option to preserve the existing target.`,
      );
    }
    for (const target of existing) {
      if (isCachedContractExecutor(executor) && target?.cache !== false) {
        assertContractInputs(
          target?.inputs,
          posix.dirname(source),
          `${source}:${name}`,
          true,
        );
      } else if (
        !isCachedContractExecutor(executor) &&
        target?.cache === true
      ) {
        throw new Error(`${source}:${name} must remain uncached.`);
      }
    }
  }
}
