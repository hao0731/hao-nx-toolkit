import {
  addDependenciesToPackageJson,
  addProjectConfiguration,
  formatFiles,
  getProjects,
  readJson,
  readNxJson,
  updateNxJson,
  writeJson,
  type GeneratorCallback,
  type Tree,
} from '@nx/devkit';
import { subset, validRange } from 'semver';
import { assertGeneratorFilesVisible } from '../../devkit/generator-files';
import type { InitGeneratorSchema } from './schema';
import { projectTags } from '../tags';

const redocly = '@redocly/cli';
const redoclyVersion = '2.97.0';
const plugin = '@hao-nx-toolkit/openapi';
const governance = 'openapi-governance';
const deletionTarget = 'check-deletions';
const deletionExecutor = `${plugin}:${deletionTarget}`;

function needsGovernanceProject(tree: Tree): boolean {
  const projects = getProjects(tree);
  const existing = projects.get(governance);
  if (
    existing?.root === governance &&
    existing.targets?.[deletionTarget]?.executor === deletionExecutor &&
    existing.targets[deletionTarget].cache === false
  ) {
    return false;
  }
  if (
    existing ||
    tree.exists(governance) ||
    tree.children(governance).length > 0
  ) {
    throw new Error(
      `Cannot create the ${governance} project because its name or directory is already in use. Rename the conflicting project or initialize without --governance.`,
    );
  }
  return true;
}

export default async function initGenerator(
  tree: Tree,
  options: InitGeneratorSchema = {},
): Promise<GeneratorCallback | void> {
  const manifest = readJson(tree, 'package.json');
  const installed =
    manifest.dependencies?.[redocly] ?? manifest.devDependencies?.[redocly];
  if (
    installed !== undefined &&
    (!validRange(installed) || !subset(installed, '^2.0.0'))
  ) {
    throw new Error(
      `${redocly} must use a compatible 2.x version. Set its version in package.json to ${redoclyVersion} and rerun the OpenAPI init generator.`,
    );
  }

  const createGovernance = options.governance && needsGovernanceProject(tree);
  const nx = readNxJson(tree) ?? {};
  const plugins = nx.plugins ?? [];
  const registered = plugins.some(
    (entry) => (typeof entry === 'string' ? entry : entry.plugin) === plugin,
  );
  assertGeneratorFilesVisible(tree, [
    ...(!registered ? ['nx.json'] : []),
    ...(createGovernance ? [`${governance}/project.json`] : []),
    ...(installed === undefined ? ['package.json'] : []),
  ]);
  if (!registered) {
    const updated = { ...nx, plugins: [...plugins, { plugin }] };
    if (tree.exists('nx.json')) updateNxJson(tree, updated);
    else writeJson(tree, 'nx.json', updated);
  }

  if (createGovernance) {
    addProjectConfiguration(tree, governance, {
      root: governance,
      ...projectTags(options.tags),
      targets: {
        [deletionTarget]: { executor: deletionExecutor, cache: false },
      },
    });
  }

  const install =
    installed === undefined
      ? addDependenciesToPackageJson(tree, {}, { [redocly]: redoclyVersion })
      : undefined;
  if (!options.skipFormat && (!registered || createGovernance || install)) {
    await formatFiles(tree, { sortRootTsconfigPaths: false });
  }
  return options.skipInstall ? undefined : install;
}
