import {
  parseJson,
  type NxJsonConfiguration,
  type ProjectGraph,
} from '@nx/devkit';
import { minimatch } from 'minimatch';
import { posix } from 'node:path';
import { parseOpenApiContractMetadata, type BreakingOptions } from '../config';
import { readOpenApiPluginOptions } from '../devkit';
import { openApiBundleExecutor } from '../devkit/contract';
import {
  contractFilesGlob,
  readOpenApiProjects,
} from '../graph/contract-projects';
import type { GitBaseline } from './git';

export interface InventoryContract {
  entry: string;
  redoclyConfig: string;
}

type BreakingMode = NonNullable<BreakingOptions['policy']>['mode'];

export interface HistoricalOpenApiContract extends InventoryContract {
  projectMode: BreakingMode;
  workspaceMode: BreakingMode;
}

export function currentInventory(
  graph: ProjectGraph,
): Map<string, InventoryContract> {
  const contracts = new Map<string, InventoryContract>();
  for (const [name, { data }] of Object.entries(graph.nodes)) {
    // Explicit metadata can remain after the Core plugin stops managing a project.
    if (
      data.metadata?.openapi === undefined ||
      !Object.values(data.targets ?? {}).some(
        ({ executor }) => executor === openApiBundleExecutor,
      )
    ) {
      continue;
    }
    const metadata = parseOpenApiContractMetadata(
      data.metadata.openapi,
      `Project "${name}"`,
    );
    contracts.set(name, {
      entry: posix.join(data.root, metadata.entry),
      redoclyConfig: posix.join(data.root, metadata.redoclyConfig),
    });
  }
  return contracts;
}

export function historicalInventory(
  snapshot: GitBaseline,
  { allowUnregistered = false } = {},
): Map<string, HistoricalOpenApiContract> {
  function readConfig<T extends object>(file: string): T {
    const bytes = snapshot.read(file);
    if (!bytes) throw new Error(`Missing tracked "${file}".`);
    let data: T;
    try {
      data = parseJson<T>(bytes.toString('utf8'));
    } catch (cause) {
      throw new Error(`Invalid JSON in "${file}".`, { cause });
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(`Expected an object in "${file}".`);
    }
    return data;
  }

  try {
    if (allowUnregistered && !snapshot.paths.includes('nx.json')) {
      return new Map();
    }
    const nxJson = readConfig<NxJsonConfiguration>('nx.json');
    const plugin = nxJson.plugins?.find(
      (item) =>
        (typeof item === 'string' ? item : item.plugin) ===
        '@hao-nx-toolkit/openapi',
    );
    if (allowUnregistered && !plugin) return new Map();
    const options = readOpenApiPluginOptions(nxJson);
    const files = snapshot.paths.filter(
      (file) =>
        minimatch(file, contractFilesGlob, { dot: true }) &&
        (!plugin ||
          typeof plugin === 'string' ||
          (withinPluginScope(file, plugin.include, true) &&
            !withinPluginScope(file, plugin.exclude, false))),
    );
    const paths = new Set(snapshot.files);
    return new Map(
      readOpenApiProjects(files, options, readConfig).map(
        ({ name, root, openapi }) => {
          const entry = posix.join(root, openapi.entry);
          if (!paths.has(entry))
            throw new Error(
              `Missing regular tracked entry "${entry}" for "${name}".`,
            );
          return [
            name,
            {
              entry,
              redoclyConfig: posix.join(root, openapi.redoclyConfig),
              projectMode: openapi.breaking?.policy?.mode,
              workspaceMode: options.breaking.policy?.mode,
            },
          ];
        },
      ),
    );
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `Cannot read the OpenAPI contract inventory at Git baseline "${snapshot.sha}". ${message} Select a baseline with tracked Core configuration and contract declarations or provide a trusted baselineFile artifact for breaking comparison.`,
      { cause },
    );
  }
}

export function historicalConfigForEntry(
  snapshot: GitBaseline,
  projectName: string,
  entry: string,
): string | undefined {
  const historical = historicalInventory(snapshot, { allowUnregistered: true });
  const matches = new Set(
    [...historical.values()]
      .filter((contract) => contract.entry === entry)
      .map((contract) => contract.redoclyConfig),
  );
  if (matches.size > 1) {
    throw new Error(
      `Multiple historical Redocly configurations apply to baselineEntry "${entry}". Provide a trusted baselineFile artifact.`,
    );
  }
  const [matchingConfig] = matches;
  return matchingConfig ?? historical.get(projectName)?.redoclyConfig;
}

function withinPluginScope(
  file: string,
  patterns: readonly string[] | undefined,
  defaultValue: boolean,
): boolean {
  if (!patterns?.length) return defaultValue;
  let included = patterns[0].startsWith('!');
  for (const pattern of patterns) {
    const exclude = pattern.startsWith('!');
    if (minimatch(file, exclude ? pattern.slice(1) : pattern, { dot: true })) {
      included = !exclude;
    }
  }
  return included;
}

export function compareInventories(
  historical: ReadonlyMap<string, InventoryContract>,
  current: ReadonlyMap<string, InventoryContract>,
  renames: Record<string, string>,
): { renamedFrom: Map<string, string>; missing: string[] } {
  const renamedFrom = new Map<string, string>();
  for (const [oldName, newName] of Object.entries(renames)) {
    if (
      !historical.has(oldName) ||
      current.has(oldName) ||
      historical.has(newName) ||
      !current.has(newName)
    ) {
      throw new Error(
        `Invalid breaking.renames mapping "${oldName}" → "${newName}". The old name must exist only in the baseline inventory and the new name only in the current inventory. Correct or remove this mapping.`,
      );
    }
    renamedFrom.set(newName, oldName);
  }
  return {
    renamedFrom,
    missing: [...historical.keys()]
      .filter((name) => !current.has(name) && !Object.hasOwn(renames, name))
      .sort(),
  };
}
