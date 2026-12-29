import {
  parseJson,
  type ExecutorContext,
  type NxJsonConfiguration,
  type ProjectConfiguration,
} from '@nx/devkit';
import { posix } from 'node:path';
import {
  parseAsyncApiContractMetadata,
  type AsyncApiContractMetadata,
} from '../config/metadata';
import { asyncapiPlugin, matchesPluginManifest } from '../config/plugin';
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

function contract(
  root: string,
  { entry, ruleset }: AsyncApiContractMetadata,
): Contract {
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
      const metadata = parseAsyncApiContractMetadata(
        data.metadata.asyncapi,
        name,
      );
      inventory.set(name, contract(data.root, metadata));
    }
  }
  return inventory;
}

export function workspaceRegistration(root: string) {
  const text = readWorkspaceFile(root, 'nx.json');
  return asyncApiRegistration(text ? parseJson<NxJsonConfiguration>(text) : {});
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
  const breakingSettings = new Map<
    string,
    { root: string; legacy: unknown[]; nested: unknown }
  >();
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
    return matchesPluginManifest(file, registration);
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
    const metadata = parseAsyncApiContractMetadata(
      projectMetadata ?? packageMetadata,
      name,
    );
    breakingSettings.set(name, {
      root,
      legacy: [
        manifest?.nx?.metadata?.asyncapiBreaking,
        project?.metadata?.asyncapiBreaking,
      ].filter((value) => value !== undefined),
      nested: metadata.breaking,
    });
    const value = contract(root, metadata);
    if (!git.files.includes(value.entry)) {
      throw new Error(
        `Missing regular tracked AsyncAPI entry "${value.entry}" in baseline ${git.sha}. Fetch the full history or provide a baselineFile artifact.`,
      );
    }
    inventory.set(name, value);
  }
  return { inventory, registration, breakingSettings };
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
