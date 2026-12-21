import {
  createProjectGraphAsync,
  getProjects,
  readJson,
  readNxJson,
  type NxJsonConfiguration,
  type ProjectConfiguration,
  type ProjectGraph,
  type TargetConfiguration,
  type Tree,
  workspaceRoot,
} from '@nx/devkit';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { codegenManifest, readCodegenManifest } from '../../config/codegen';
import { inferredContractTargets } from '../../config/contract-targets';
import {
  assertContractTargets,
  parseProtobufPluginOptions,
  protobufPlugin,
  registrations,
  registrationsForProjectManifest,
  scansManifest,
  type PackageProject,
} from '../../config/plugin';
import {
  type ContractOutput,
  validateBundles,
  validateNewProjectRoot,
} from '../../graph/validate-bundles';
import { checkLocation, projectAt } from '../locations';
import { matchingDefaults, mergeContractTarget } from './target-defaults';

export async function preflightContract(
  tree: Tree,
  source: string,
  root: string,
  name: string,
  project: Partial<ProjectConfiguration>,
  manifest: PackageProject = {},
  npmTags: string[] = [],
  context?: { graph: ProjectGraph | undefined; creating?: boolean },
) {
  const nx = readNxJson(tree) ?? {};
  const entries = registrations(nx);
  const graph = context ? context.graph : await effectiveWorkspaceGraph(tree);
  const existing = projectAt(tree, name, root, graph);
  if (existing && (!context || context.creating)) {
    throw new Error(
      `Project "${name}" already exists at "${root}". Use protobuf:adopt for existing sources.`,
    );
  }
  const generatedFile = root + '/' + codegenManifest;
  checkLocation(tree, generatedFile);
  if (tree.exists(generatedFile) || tree.children(generatedFile).length) {
    throw new Error(
      `Declare a separate Protobuf generated project instead of placing "${codegenManifest}" beside the contract at "${root}".`,
    );
  }
  const { peers, treeOutputs } = peerProjects(tree, nx, name, graph);
  validateNewProjectRoot(root, name, peers, treeOutputs);
  validateBundles(tree.root, { ...peers, [name]: { root } }, treeOutputs);
  for (const entry of entries.length ? entries : [protobufPlugin]) {
    if (!scansManifest(entry, source)) continue;
    const options = parseProtobufPluginOptions(
      typeof entry === 'string' ? undefined : entry.options,
    );
    if (existing) {
      assertContractTargets(existing, {}, options, source);
    }
    assertContractTargets(project, manifest, options, source);
    const targets = effectiveTargets(
      nx,
      root,
      name,
      options,
      project,
      manifest,
      [...npmTags, ...(existing?.tags ?? [])],
    );

    validateBundles(
      tree.root,
      {
        ...peers,
        [name]: {
          root,
          name,
          metadata: { protobuf: { config: 'buf.yaml' }, protobufModule: '.' },
          targets,
        },
      },
      treeOutputs,
    );
  }
}

export function assertProspectiveContract(
  nx: NxJsonConfiguration,
  source: string,
  name: string,
  project: ProjectConfiguration,
) {
  for (const entry of registrationsForProjectManifest(nx, source)) {
    const options = parseProtobufPluginOptions(
      typeof entry === 'string' ? undefined : entry.options,
    );
    const targets = inferredContractTargets(project.root, name, options);
    for (const [target, expected] of Object.entries(targets)) {
      if (
        project.targets?.[target]?.executor !== expected.executor ||
        (expected.cache === false && project.targets[target].cache === true)
      )
        throw new Error(
          `Project "${name}:${target}" must retain its inferred Protobuf task.`,
        );
    }
    assertContractTargets(project, {}, options, source);
  }
}

export function assertCanAddProjectRoot(
  tree: Tree,
  root: string,
  name: string,
  graph: ProjectGraph | undefined,
) {
  if (projectAt(tree, name, root, graph)) {
    throw new Error(`Project "${name}" already exists at "${root}".`);
  }
  const nx = readNxJson(tree) ?? {};
  const { peers, treeOutputs } = peerProjects(tree, nx, name, graph);
  validateNewProjectRoot(root, name, peers, treeOutputs);
  validateBundles(tree.root, { ...peers, [name]: { root } }, treeOutputs);
}

function peerProjects(
  tree: Tree,
  nx: NxJsonConfiguration,
  name: string,
  graph: ProjectGraph | undefined,
) {
  const entries = registrations(nx);
  const peers: Record<string, ProjectConfiguration> = Object.fromEntries(
    Object.values(graph?.nodes ?? {})
      .filter((node) => node.name !== name)
      .map(({ name, data }) => [name, data]),
  );
  const treeOutputs: ContractOutput[] = [];
  for (const [peer, { root }] of getProjects(tree)) {
    if (peer === name) continue;
    // The graph has already merged plugin inference, defaults, and manifest layers.
    if (peers[peer]?.root === root) continue;
    peers[peer] = { root };
    if (root === '.') continue;
    const projectFile = root + '/project.json';
    const packageFile = root + '/package.json';
    const manifest = tree.isFile(packageFile)
      ? readJson<PackageProject>(tree, packageFile)
      : {};
    const project = tree.isFile(projectFile)
      ? readJson<Partial<ProjectConfiguration>>(tree, projectFile)
      : {};
    const npmTags = tree.isFile(packageFile)
      ? [
          manifest.private ? 'npm:private' : 'npm:public',
          ...(manifest.keywords ?? []).map((keyword) => 'npm:' + keyword),
        ]
      : [];
    const authoredTargets = { ...manifest.nx?.targets };
    for (const [target, layer] of Object.entries(project.targets ?? {})) {
      const base = authoredTargets[target];
      authoredTargets[target] = mergeAuthoredTarget(base, layer);
    }
    peers[peer].targets = authoredTargets;
    const codegenFile = root + '/' + codegenManifest;
    const codegen = tree.read(codegenFile, 'utf8');
    if (
      codegen !== null &&
      entries.some(
        (entry) =>
          (tree.isFile(projectFile) && scansManifest(entry, projectFile)) ||
          (tree.isFile(packageFile) && scansManifest(entry, packageFile)),
      )
    ) {
      const { outputPath } = readCodegenManifest(codegen, codegenFile, root);
      treeOutputs.push({ path: outputPath, owner: codegenFile, project: peer });
    }
    const targets: NonNullable<ProjectConfiguration['targets']> = {};
    let contract = false;
    for (const entry of entries) {
      const scopedProject = scansManifest(entry, projectFile) ? project : {};
      const scopedPackage = scansManifest(entry, packageFile) ? manifest : {};
      const metadata =
        scopedProject.metadata?.protobuf ??
        scopedPackage.nx?.metadata?.protobuf;
      if (metadata?.config !== 'buf.yaml') continue;
      contract = true;
      const options = parseProtobufPluginOptions(
        typeof entry === 'string' ? undefined : entry.options,
      );
      Object.assign(
        targets,
        effectiveTargets(nx, root, peer, options, project, manifest, npmTags),
      );
    }
    if (contract) {
      peers[peer] = {
        root,
        metadata: { protobuf: { config: 'buf.yaml' }, protobufModule: '.' },
        targets: { ...peers[peer].targets, ...targets },
      };
    }
  }
  return { peers, treeOutputs };
}

export function effectiveWorkspaceGraph(tree: Tree) {
  // The disk graph cannot reflect the changes in a composed generator's Tree.
  if (
    tree.listChanges().length ||
    !existsSync(join(tree.root, 'nx.json')) ||
    realpathSync(tree.root) !== realpathSync(workspaceRoot)
  )
    return;
  return createProjectGraphAsync();
}

function mergeAuthoredTarget(
  base: TargetConfiguration | undefined,
  layer: TargetConfiguration,
) {
  if (
    !base ||
    layer.command ||
    (base.executor && layer.executor && base.executor !== layer.executor)
  )
    return layer;
  const result = mergeContractTarget(base, layer);
  return { ...result, executor: layer.executor ?? base.executor };
}

function effectiveTargets(
  nx: NxJsonConfiguration,
  root: string,
  name: string,
  options: ReturnType<typeof parseProtobufPluginOptions>,
  project: Partial<ProjectConfiguration>,
  manifest: PackageProject,
  npmTags: string[],
) {
  const targets = inferredContractTargets(root, name, options);
  for (const [target, inferred] of Object.entries(targets)) {
    const packageTarget = manifest.nx?.targets?.[target];
    const projectTarget = project.targets?.[target];
    const plugin =
      packageTarget?.executor || projectTarget?.executor
        ? undefined
        : protobufPlugin;
    const defaults = matchingDefaults(nx.targetDefaults ?? {}, target, {
      name,
      root,
      tags: [...npmTags, ...(manifest.nx?.tags ?? []), ...(project.tags ?? [])],
      plugin,
      executor: inferred.executor,
    });
    for (const layer of [...defaults, packageTarget, projectTarget]) {
      if (layer) targets[target] = mergeContractTarget(targets[target], layer);
    }
  }
  return targets;
}
