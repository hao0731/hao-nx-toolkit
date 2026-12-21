import {
  addDependenciesToPackageJson,
  addProjectConfiguration,
  getProjects,
  formatFiles,
  readJson,
  type GeneratorCallback,
  type ProjectConfiguration,
  type ProjectGraph,
  readNxJson,
  updateNxJson,
  writeJson,
  type Tree,
} from '@nx/devkit';
import {
  matchesPluginManifest,
  readAsyncApiPluginOptions,
} from '../../config/plugin';
import { assertGovernanceTarget } from '../../config/contract-targets';
import { preflightGovernanceDefaults } from '../../config/target-defaults';
import {
  validateProjectWrites,
  validateRegistrationWrites,
} from '../prospective-graph';
import { effectiveWorkspaceGraph, preflightBundle } from '../output-preflight';
import { asyncapiPlugin } from '../../devkit';
import { toolVersions } from '../../tools/versions';
import type { InitGeneratorSchema } from './schema';
import { projectTags } from '../tags';

export default async function initGenerator(
  tree: Tree,
  options: InitGeneratorSchema = {},
): Promise<GeneratorCallback | void> {
  const nx = readNxJson(tree) ?? {};
  const plugins = nx.plugins ?? [];
  const registered = plugins.some(
    (entry) =>
      (typeof entry === 'string' ? entry : entry.plugin) === asyncapiPlugin,
  );

  const manifest = readJson(tree, 'package.json');
  const pending: Record<string, string> = {};
  for (const [name, version] of Object.entries(toolVersions)) {
    if (name === '@asyncapi/modelina' && !options.models) continue;
    const declared = [
      manifest.dependencies?.[name],
      manifest.devDependencies?.[name],
    ].filter((value) => value !== undefined);
    if (declared.some((value) => value !== version)) {
      throw new Error(
        `${name} requires the pinned version ${version}. Resolve the conflicting version in package.json and rerun AsyncAPI init.`,
      );
    }
    if (!declared.length) pending[name] = version;
  }

  const graph = options.governance
    ? await effectiveWorkspaceGraph(tree)
    : undefined;
  const existingGovernance =
    graph?.nodes[governance]?.data ?? getProjects(tree).get(governance);
  const createGovernance =
    options.governance &&
    needsGovernanceProject(tree, existingGovernance, graph);
  if (createGovernance) {
    await preflightBundle(
      tree,
      getProjects(tree),
      governance,
      governance,
      registered ? readAsyncApiPluginOptions(nx) : undefined,
    );
  }
  const updated = registered
    ? nx
    : {
        ...nx,
        plugins: [...plugins, { plugin: asyncapiPlugin }],
      };
  const governanceTags = createGovernance ? projectTags(options.tags) : {};
  const target = readAsyncApiPluginOptions(updated).checkDeletionsTargetName;
  if (options.governance) {
    const registration = updated.plugins?.find(
      (plugin) =>
        (typeof plugin === 'string' ? plugin : plugin.plugin) ===
        asyncapiPlugin,
    );
    const file = governance + '/project.json';
    if (registration && !matchesPluginManifest(file, registration))
      throw new Error(
        `Cannot create ${governance} without its deletion check. Update the AsyncAPI plugin scope to include ${file}.`,
      );
    if (!createGovernance && registered && graph) {
      const configuration = existingGovernance?.targets?.[target];
      if (configuration?.executor !== asyncapiPlugin + ':check-deletions')
        throw new Error(
          `Project "${governance}" must retain its AsyncAPI deletion check "${target}".`,
        );
      assertGovernanceTarget(governance, target, configuration);
    } else if (createGovernance || !graph) {
      preflightGovernanceDefaults(
        updated,
        {
          name: governance,
          root: governance,
          tags: existingGovernance?.tags ?? governanceTags.tags,
        },
        target,
      );
    }
  }
  const configure = (candidate: Tree) => {
    if (createGovernance) {
      addProjectConfiguration(candidate, governance, {
        root: governance,
        ...governanceTags,
        metadata: { asyncapiGovernance: true },
      });
    }
    if (!registered) {
      if (candidate.exists('nx.json')) updateNxJson(candidate, updated);
      else writeJson(candidate, 'nx.json', updated);
    }
    return Object.keys(pending).length
      ? addDependenciesToPackageJson(candidate, {}, pending)
      : undefined;
  };
  const governanceExecutor = asyncapiPlugin + ':check-deletions';
  const install = !registered
    ? await validateRegistrationWrites(
        tree,
        configure,
        options.governance
          ? {
              name: governance,
              root: governance,
              executors: [[target, governanceExecutor]],
              validate: (project) =>
                assertGovernanceTarget(
                  governance,
                  target,
                  project.targets![target],
                ),
            }
          : undefined,
      )
    : createGovernance
      ? await validateProjectWrites(
          tree,
          governance,
          governance,
          [[target, governanceExecutor]],
          configure,
        )
      : configure(tree);
  if (!options.skipFormat && (!registered || createGovernance || install)) {
    await formatFiles(tree, { sortRootTsconfigPaths: false });
  }
  return options.skipInstall ? undefined : install;
}

const governance = 'asyncapi-governance';

function needsGovernanceProject(
  tree: Tree,
  existing: ProjectConfiguration | undefined,
  graph: ProjectGraph | undefined,
): boolean {
  if (
    existing?.root === governance &&
    existing.metadata?.asyncapiGovernance === true
  ) {
    return false;
  }
  if (
    existing ||
    Object.values(graph?.nodes ?? {}).some(
      ({ data }) => data.root === governance,
    ) ||
    tree.exists(governance) ||
    tree.children(governance).length
  ) {
    throw new Error(
      `Cannot create ${governance} because its name or directory is already in use. Rename the conflicting project or omit --governance.`,
    );
  }
  return true;
}
