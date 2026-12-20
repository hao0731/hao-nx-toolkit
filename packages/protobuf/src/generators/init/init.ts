import {
  formatFiles,
  readNxJson,
  updateNxJson,
  writeJson,
  type Tree,
} from '@nx/devkit';
import { protobufPlugin } from '../../devkit';
import type { InitGeneratorSchema } from './schema';

export default async function initGenerator(
  tree: Tree,
  options: InitGeneratorSchema = {},
): Promise<void> {
  const nx = readNxJson(tree) ?? {};
  const plugins = nx.plugins ?? [];
  if (
    plugins.some(
      (entry) =>
        (typeof entry === 'string' ? entry : entry.plugin) === protobufPlugin,
    )
  ) {
    return;
  }

  const updated = { ...nx, plugins: [...plugins, { plugin: protobufPlugin }] };
  if (tree.exists('nx.json')) {
    updateNxJson(tree, updated);
  } else {
    writeJson(tree, 'nx.json', updated);
  }
  if (!options.skipFormat) {
    await formatFiles(tree, { sortRootTsconfigPaths: false });
  }
}
