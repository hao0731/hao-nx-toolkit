import {
  parseJson,
  type NxJsonConfiguration,
  type ProjectGraph,
  type ProjectConfiguration,
} from '@nx/devkit';
import { matchesGlob, posix } from 'node:path';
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

function matches(
  file: string,
  patterns: readonly string[] | undefined,
  fallback: boolean,
) {
  if (!patterns?.length) return fallback;
  let selected = patterns[0].startsWith('!');
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!');
    if (matchesGlob(file, negated ? pattern.slice(1) : pattern))
      selected = !negated;
  }
  return selected;
}

export function historicalInventory(snapshot: Snapshot) {
  const nx = parseJson<NxJsonConfiguration>(
    snapshot.read('nx.json').toString('utf8'),
  );
  const entries =
    nx.plugins?.filter(
      (entry) =>
        (typeof entry === 'string' ? entry : entry.plugin) ===
        '@hao-nx-toolkit/protobuf',
    ) ?? [];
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
      !entries.some(
        (entry) =>
          typeof entry === 'string' ||
          (matches(file, entry.include, true) &&
            !matches(file, entry.exclude, false)),
      )
    )
      continue;
    const root = posix.dirname(file);
    const pair = manifests.get(root) ?? {};
    if (basename === 'project.json')
      pair.project = parseJson(snapshot.read(file).toString('utf8'));
    else pair.package = parseJson(snapshot.read(file).toString('utf8'));
    manifests.set(root, pair);
  }
  const result = new Map<string, string>();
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
    result.set(name, root);
  }
  return result;
}

export function compareInventories(
  historical: Map<string, string>,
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
