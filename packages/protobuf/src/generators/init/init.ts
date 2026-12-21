import {
  addDependenciesToPackageJson,
  addProjectConfiguration,
  getProjects,
  formatFiles,
  readJson,
  type GeneratorCallback,
  readNxJson,
  updateNxJson,
  writeJson,
  type Tree,
  type ProjectGraph,
  type TargetConfiguration,
} from '@nx/devkit';
import { parseProtobufPluginOptions, protobufPlugin } from '../../devkit';
import { assertGovernanceTarget } from '../../config/contract-inputs';
import {
  matchingDefaults,
  mergeContractTarget,
} from '../contract/target-defaults';
import { toolVersions } from '../../tools/versions';
import {
  assertCanAddProjectRoot,
  effectiveWorkspaceGraph,
} from '../contract/preflight';
import {
  candidateProject,
  validateProspectiveInitialization,
} from '../prospective-graph';
import type { InitGeneratorSchema } from './schema';
import { projectTags } from '../tags';

const governanceProject = 'protobuf-governance';
const deletionExecutor = `${protobufPlugin}:check-deletions`;

function governanceNeeded(
  tree: Tree,
  target: string,
  graph: ProjectGraph | undefined,
): boolean {
  const existing =
    graph?.nodes[governanceProject]?.data ??
    getProjects(tree).get(governanceProject);
  if (existing?.root === governanceProject) {
    assertGovernanceTarget(
      governanceProject + ':' + target,
      existing.targets?.[target],
    );
    return false;
  }
  if (
    existing ||
    tree.exists(governanceProject) ||
    tree.children(governanceProject).length > 0
  ) {
    throw new Error(
      `Cannot create ${governanceProject} because its name or directory is already in use.`,
    );
  }
  assertCanAddProjectRoot(tree, governanceProject, governanceProject, graph);
  return true;
}

export default async function initGenerator(
  tree: Tree,
  options: InitGeneratorSchema = {},
): Promise<GeneratorCallback | void> {
  const nx = readNxJson(tree) ?? {};
  const plugins = nx.plugins ?? [];
  const registered = plugins.some(
    (entry) =>
      (typeof entry === 'string' ? entry : entry.plugin) === protobufPlugin,
  );
  const entry = plugins.find(
    (value) => typeof value !== 'string' && value.plugin === protobufPlugin,
  );
  const pluginOptions = typeof entry === 'object' ? entry.options : undefined;
  const { checkDeletionsTargetName: target } =
    parseProtobufPluginOptions(pluginOptions);
  const graph = options.governance
    ? await effectiveWorkspaceGraph(tree)
    : undefined;
  const createGovernance =
    options.governance && governanceNeeded(tree, target, graph);
  const pkg = readJson(tree, 'package.json');
  const buf = '@bufbuild/buf';
  const version = toolVersions[buf];
  const declared = [pkg.dependencies?.[buf], pkg.devDependencies?.[buf]].filter(
    (value) => value !== undefined,
  );
  if (declared.some((value) => value !== version)) {
    throw new Error(
      `Set ${buf} to ${version} in package.json before initializing Protobuf.`,
    );
  }
  const updated = registered
    ? nx
    : {
        ...nx,
        plugins: [...plugins, { plugin: protobufPlugin }],
      };
  const governance = {
    root: governanceProject,
    ...(createGovernance ? projectTags(options.tags) : {}),
    targets: { [target]: { executor: deletionExecutor, cache: false } },
  };
  if (options.governance && (!graph || createGovernance)) {
    const identity = {
      name: governanceProject,
      root: governanceProject,
      tags: createGovernance
        ? (governance.tags ?? [])
        : (getProjects(tree).get(governanceProject)?.tags ?? []),
      executor: deletionExecutor,
      plugin: undefined,
    };
    const authored = createGovernance
      ? governance.targets[target]
      : getProjects(tree).get(governanceProject)?.targets?.[target];
    let effective: TargetConfiguration = {};
    for (const layer of matchingDefaults(
      updated.targetDefaults ?? {},
      target,
      identity,
    ))
      effective = mergeContractTarget(effective, layer);
    if (authored)
      effective = {
        ...mergeContractTarget(effective, authored),
        executor: authored.executor,
      };
    assertGovernanceTarget(governanceProject + ':' + target, effective);
  }
  if (!registered || createGovernance) {
    await validateProspectiveInitialization(
      tree,
      {
        ...(!registered ? { 'nx.json': JSON.stringify(updated) } : {}),
        ...(createGovernance
          ? candidateProject(tree, governanceProject, governance)
          : {}),
        ...(!declared.length
          ? {
              'package.json': JSON.stringify({
                ...pkg,
                devDependencies: { ...pkg.devDependencies, [buf]: version },
              }),
            }
          : {}),
      },
      options.governance
        ? {
            name: governanceProject,
            root: governanceProject,
            validate: (resolved) =>
              assertGovernanceTarget(
                governanceProject + ':' + target,
                resolved.targets?.[target],
              ),
          }
        : undefined,
    );
  }
  if (!registered) {
    if (tree.exists('nx.json')) updateNxJson(tree, updated);
    else writeJson(tree, 'nx.json', updated);
  }
  if (createGovernance)
    addProjectConfiguration(tree, governanceProject, governance);
  const install =
    declared.length === 0
      ? addDependenciesToPackageJson(tree, {}, { [buf]: version })
      : undefined;
  if (!options.skipFormat && (!registered || createGovernance || install)) {
    await formatFiles(tree, { sortRootTsconfigPaths: false });
  }
  return options.skipInstall ? undefined : install;
}
