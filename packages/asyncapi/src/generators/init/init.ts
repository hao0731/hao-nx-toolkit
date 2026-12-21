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
} from '@nx/devkit';
import { readAsyncApiPluginOptions } from '../../config/plugin';
import { effectiveWorkspaceGraph, preflightBundle } from '../output-preflight';
import { asyncapiPlugin } from '../../devkit';
import { toolVersions } from '../../tools/versions';
import type { InitGeneratorSchema } from './schema';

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

  const createGovernance =
    options.governance && (await needsGovernanceProject(tree));
  if (createGovernance) {
    await preflightBundle(
      tree,
      getProjects(tree),
      governance,
      governance,
      registered ? readAsyncApiPluginOptions(nx) : undefined,
    );
  }
  if (createGovernance) {
    addProjectConfiguration(tree, governance, {
      root: governance,
      tags: ['scope:shared', 'role:production'],
      metadata: { asyncapiGovernance: true },
    });
  }
  if (!registered) {
    const updated = {
      ...nx,
      plugins: [...plugins, { plugin: asyncapiPlugin }],
    };
    if (tree.exists('nx.json')) updateNxJson(tree, updated);
    else writeJson(tree, 'nx.json', updated);
  }
  const install = Object.keys(pending).length
    ? addDependenciesToPackageJson(tree, {}, pending)
    : undefined;
  if (!options.skipFormat && (!registered || createGovernance || install)) {
    await formatFiles(tree, { sortRootTsconfigPaths: false });
  }
  return options.skipInstall ? undefined : install;
}

const governance = 'asyncapi-governance';

async function needsGovernanceProject(tree: Tree): Promise<boolean> {
  const graph = await effectiveWorkspaceGraph(tree);
  const existing =
    graph?.nodes[governance]?.data ?? getProjects(tree).get(governance);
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
