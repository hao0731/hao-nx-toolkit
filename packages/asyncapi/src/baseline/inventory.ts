import {
  parseJson,
  type ExecutorContext,
  type NxJsonConfiguration,
  type ProjectConfiguration,
} from '@nx/devkit';
import { minimatch } from 'minimatch';
import { posix } from 'node:path';
import { parseAsyncApiContractMetadata } from '../config/metadata';
import { asyncapiPlugin } from '../config/plugin';
import { readWorkspaceFile } from '../config/files';
import { projectName } from '../generators/paths';
import type { GitBaseline } from './git';

export interface Contract {
  entry: string;
  ruleset?: string;
}

export function asyncApiRegistration(json: NxJsonConfiguration) {
  const plugins = (json.plugins ?? []).filter(
    (entry) =>
      (typeof entry === 'string' ? entry : entry.plugin) === asyncapiPlugin,
  );
  if (plugins.length > 1)
    throw new Error(
      'Multiple AsyncAPI plugin registrations make inventory ambiguous.',
    );
  return plugins[0];
}

function contract(root: string, metadata: unknown, name: string): Contract {
  const { entry, ruleset } = parseAsyncApiContractMetadata(metadata, name);
  return {
    entry: posix.join(root, entry),
    ...(ruleset && { ruleset: posix.join(root, ruleset) }),
  };
}

export function currentInventory(context: ExecutorContext) {
  const inventory = new Map<string, Contract>();
  for (const [name, { data }] of Object.entries(context.projectGraph.nodes)) {
    if (
      data.metadata?.asyncapi !== undefined &&
      Object.values(data.targets ?? {}).some(
        ({ executor }) => executor === asyncapiPlugin + ':bundle',
      )
    ) {
      inventory.set(name, contract(data.root, data.metadata.asyncapi, name));
    }
  }
  return inventory;
}

export function workspaceRegistration(root: string) {
  const text = readWorkspaceFile(root, 'nx.json');
  return asyncApiRegistration(text ? parseJson<NxJsonConfiguration>(text) : {});
}

function matchesManifest(
  file: string,
  patterns: string[] | undefined,
  fallback: boolean,
) {
  if (!patterns?.length) return fallback;
  // As in Nx plugin registration, the last matching include or exclude wins.
  let selected = patterns[0].startsWith('!');
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!');
    if (minimatch(file, negated ? pattern.slice(1) : pattern, { dot: true }))
      selected = !negated;
  }
  return selected;
}

export function historicalInventory(git: GitBaseline) {
  function read<T extends object>(file: string): T | undefined {
    const text = git.read(file)?.toString('utf8');
    return text === undefined ? undefined : parseJson<T>(text);
  }
  const registration = asyncApiRegistration(
    read<NxJsonConfiguration>('nx.json') ?? {},
  );
  const inventory = new Map<string, Contract>();
  if (!registration) {
    throw new Error(
      'Git baseline ' +
        git.sha +
        ' has no AsyncAPI plugin registration. A historical inventory is required. Select an enrolled baseline or provide a baselineFile artifact for content comparison.',
    );
  }
  const projects = new Map<
    string,
    {
      project?: Partial<ProjectConfiguration>;
      manifest?: { name?: string; nx?: Partial<ProjectConfiguration> };
    }
  >();
  const visible = (file: string) => {
    if (
      /^(?:node_modules|\.git|\.nx)\//.test(file) ||
      file.includes('/node_modules/')
    )
      return false;
    if (typeof registration === 'string') return true;
    return (
      matchesManifest(file, registration.include, true) &&
      !matchesManifest(file, registration.exclude, false)
    );
  };
  for (const file of git.paths.filter(
    (path) => /(?:^|\/)(?:project|package)\.json$/.test(path) && visible(path),
  )) {
    const root = posix.dirname(file);
    const group = projects.get(root) ?? {};
    if (posix.basename(file) === 'project.json') group.project = read(file);
    else group.manifest = read(file);
    projects.set(root, group);
  }
  for (const [root, { project, manifest }] of projects) {
    const projectMetadata = project?.metadata?.asyncapi;
    const packageMetadata = manifest?.nx?.metadata?.asyncapi;
    if (projectMetadata === undefined && packageMetadata === undefined)
      continue;
    if (projectMetadata !== undefined && packageMetadata !== undefined) {
      throw new Error(
        `Duplicate AsyncAPI metadata at "${root}" in baseline ${git.sha}.`,
      );
    }
    const name = projectName(
      project?.name ??
        manifest?.nx?.name ??
        manifest?.name ??
        posix.basename(root),
    );
    if (inventory.has(name))
      throw new Error(`Duplicate baseline AsyncAPI project "${name}".`);
    const value = contract(root, projectMetadata ?? packageMetadata, name);
    if (!git.files.includes(value.entry)) {
      throw new Error(
        `Missing regular tracked AsyncAPI entry "${value.entry}" in baseline ${git.sha}. Fetch the full history or provide a baselineFile artifact.`,
      );
    }
    inventory.set(name, value);
  }
  return { inventory, registration };
}

export function compareInventories(
  historical: ReadonlyMap<string, Contract>,
  current: ReadonlyMap<string, Contract>,
  renames: Record<string, string>,
) {
  const renamedFrom = new Map<string, string>();
  for (const [oldName, newName] of Object.entries(renames)) {
    if (
      !historical.has(oldName) ||
      current.has(oldName) ||
      historical.has(newName) ||
      !current.has(newName) ||
      renamedFrom.has(newName)
    ) {
      throw new Error(
        `Invalid AsyncAPI rename "${oldName}" → "${newName}". Use a one-to-one mapping from historical-only to current-only projects.`,
      );
    }
    renamedFrom.set(newName, oldName);
  }
  const missing = [...historical.keys()]
    .filter((name) => !current.has(name) && !Object.hasOwn(renames, name))
    .sort();
  return { renamedFrom, missing };
}
