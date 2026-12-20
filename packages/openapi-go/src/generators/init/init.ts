import { createRequire } from 'node:module';
import { join } from 'node:path';
import { formatFiles, readNxJson, updateNxJson, type Tree } from '@nx/devkit';
import { resolveCorePeer } from '../../config/core-peer';
import type { InitGeneratorSchema } from './schema';

const plugin = '@hao-nx-toolkit/openapi-go';

export default async function initGenerator(
  tree: Tree,
  options: InitGeneratorSchema = {},
): Promise<void> {
  resolveCorePeer(tree.root);
  const nx = readNxJson(tree) ?? {};
  const requireFromWorkspace = createRequire(join(tree.root, 'package.json'));
  const { assertGeneratorFilesVisible, readOpenApiPluginOptions } =
    requireFromWorkspace(
      '@hao-nx-toolkit/openapi/devkit',
    ) as typeof import('@hao-nx-toolkit/openapi/devkit');
  readOpenApiPluginOptions(nx);
  const plugins = nx.plugins ?? [];
  const registrations = plugins.filter(
    (entry) => (typeof entry === 'string' ? entry : entry.plugin) === plugin,
  );
  if (registrations.length > 1) {
    throw new Error(
      `nx.json has multiple ${plugin} plugin registrations. Consolidate the options into one registration.`,
    );
  }
  if (registrations.length === 0) {
    assertGeneratorFilesVisible(tree, ['nx.json']);
    updateNxJson(tree, { ...nx, plugins: [...plugins, { plugin }] });
    if (!options.skipFormat) await formatFiles(tree);
  }
}
