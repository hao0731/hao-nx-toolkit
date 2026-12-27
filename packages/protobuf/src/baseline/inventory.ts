import {
  parseJson,
  type NxJsonConfiguration,
  type ProjectGraph,
  type ProjectConfiguration,
} from '@nx/devkit';
import { posix } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  registrations,
  scansManifest,
  workspaceProtobufRegistration,
} from '../config/plugin';
import { safePath } from '../executors/contract';
import { protobufBundleExecutor } from '../devkit/contract';
import { checkProjectName } from '../generators/locations';
import type { Snapshot } from './git';

export function currentInventory(graph: ProjectGraph) {
  return new Map(
    Object.entries(graph.nodes).flatMap(([name, { data }]) =>
      data.metadata?.protobuf?.config === 'buf.yaml' &&
      Object.values(data.targets ?? {}).some(
        (target) => target.executor === protobufBundleExecutor,
      )
        ? [[name, data.root] as const]
        : [],
    ),
  );
}

function snapshotConfig(snapshot: Snapshot) {
  return parseJson<NxJsonConfiguration>(
    snapshot.read('nx.json').toString('utf8'),
  );
}

export function changedInventoryScope(snapshot: Snapshot, workspace: string) {
  function filters(config: NxJsonConfiguration) {
    return registrations(config).map((entry) => ({
      include: typeof entry === 'string' ? [] : (entry.include ?? []),
      exclude: typeof entry === 'string' ? [] : (entry.exclude ?? []),
    }));
  }
  const current = parseJson<NxJsonConfiguration>(
    readFileSync(safePath(workspace, 'nx.json'), 'utf8'),
  );
  if (
    JSON.stringify(filters(current)) !==
    JSON.stringify(filters(snapshotConfig(snapshot)))
  ) {
    return 'nx.json';
  }
  for (const path of ['.nxignore', '.gitignore']) {
    const historical = snapshot.paths.includes(path)
      ? snapshot.read(path).toString('utf8')
      : '';
    let active = '';
    try {
      active = readFileSync(safePath(workspace, path), 'utf8');
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
    }
    if (historical !== active) return path;
  }
  return undefined;
}

export interface HistoricalProject {
  root: string;
  breaking?: unknown;
  workspaceRegistration: () => ReturnType<typeof workspaceProtobufRegistration>;
}

export function historicalInventory(snapshot: Snapshot) {
  const config = snapshotConfig(snapshot);
  const entries = registrations(config);
  if (!entries.length)
    throw new Error(
      'The Git baseline does not contain a tracked Protobuf plugin registration. Choose a baseline with a complete inventory or use baselineFile.',
    );
  const manifests = new Map<
    string,
    {
      project?: Partial<ProjectConfiguration>;
      package?: { name?: string; nx?: Partial<ProjectConfiguration> };
    }
  >();
  for (const file of snapshot.paths) {
    const basename = posix.basename(file);
    if (
      !['project.json', 'package.json'].includes(basename) ||
      !entries.some((entry) => scansManifest(entry, file))
    )
      continue;
    const root = posix.dirname(file);
    const pair = manifests.get(root) ?? {};
    if (basename === 'project.json')
      pair.project = parseJson(snapshot.read(file).toString('utf8'));
    else pair.package = parseJson(snapshot.read(file).toString('utf8'));
    manifests.set(root, pair);
  }
  const result = new Map<string, HistoricalProject>();
  const tracked = new Set(snapshot.paths);
  for (const [root, { project, package: pkg }] of manifests) {
    const projectMetadata = project?.metadata?.protobuf;
    const packageMetadata = pkg?.nx?.metadata?.protobuf;
    if (projectMetadata === undefined && packageMetadata === undefined)
      continue;
    const metadata = projectMetadata ?? packageMetadata;
    const name =
      project?.name ?? pkg?.nx?.name ?? pkg?.name ?? posix.basename(root);
    checkProjectName(name);
    if (
      root === '.' ||
      metadata?.config !== 'buf.yaml' ||
      result.has(name) ||
      (projectMetadata !== undefined && packageMetadata !== undefined)
    ) {
      throw new Error(
        `Invalid historical Protobuf project declaration "${name}" at "${root}".`,
      );
    }
    snapshot.read(posix.join(root, 'buf.yaml'));
    result.set(name, {
      root,
      breaking: metadata.breaking,
      workspaceRegistration() {
        const files = ['project.json', 'package.json'].filter((file) =>
          tracked.has(posix.join(root, file)),
        );
        return workspaceProtobufRegistration(config, root, files);
      },
    });
  }
  return { projects: result, registrations: entries };
}

export function compareInventories(
  historical: ReadonlyMap<string, HistoricalProject>,
  current: Map<string, string>,
  renames: Record<string, string> = {},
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
        `Invalid Protobuf rename "${oldName}" → "${newName}". Map each missing historical contract to one distinct new contract.`,
      );
    }
    renamedFrom.set(newName, oldName);
  }
  const mapped = new Set(renamedFrom.values());
  const missing = [...historical.keys()]
    .filter((name) => !current.has(name) && !mapped.has(name))
    .sort();
  return { renamedFrom, missing };
}
