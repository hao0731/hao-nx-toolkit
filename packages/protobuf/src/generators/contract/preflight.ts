import { readNxJson, type ProjectConfiguration, type Tree } from '@nx/devkit';
import { inferredContractTargets } from '../../config/contract-targets';
import {
  assertContractTargets,
  parseProtobufPluginOptions,
  protobufPlugin,
  registrations,
  scansManifest,
  type PackageProject,
} from '../../config/plugin';
import { validateBundles } from '../../graph/validate-bundles';
import { matchingDefaults, mergeContractTarget } from './target-defaults';

export function preflightContract(
  tree: Tree,
  source: string,
  root: string,
  name: string,
  project: Partial<ProjectConfiguration>,
  manifest: PackageProject = {},
  npmTags: string[] = [],
) {
  const nx = readNxJson(tree) ?? {};
  const entries = registrations(nx);
  for (const entry of entries.length ? entries : [protobufPlugin]) {
    if (!scansManifest(entry, source)) continue;
    const options = parseProtobufPluginOptions(
      typeof entry === 'string' ? undefined : entry.options,
    );
    assertContractTargets(project, manifest, options, source);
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
        tags: [
          ...npmTags,
          ...(manifest.nx?.tags ?? []),
          ...(project.tags ?? []),
        ],
        plugin,
        executor: inferred.executor,
      });
      for (const layer of [...defaults, packageTarget, projectTarget]) {
        if (layer)
          targets[target] = mergeContractTarget(targets[target], layer);
      }
    }

    validateBundles(tree.root, {
      [name]: {
        root,
        name,
        metadata: { protobuf: { config: 'buf.yaml' }, protobufModule: '.' },
        targets,
      },
    });
  }
}
