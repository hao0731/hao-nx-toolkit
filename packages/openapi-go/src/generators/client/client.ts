import type { Tree } from '@nx/devkit';
import { scaffoldGeneratedProject } from '../generated-project';
import type { ClientGeneratorSchema } from './schema';

export default async function clientGenerator(
  tree: Tree,
  options: ClientGeneratorSchema,
): Promise<void> {
  await scaffoldGeneratedProject(tree, options, 'client', {
    generate: { models: true, client: true },
  });
}
