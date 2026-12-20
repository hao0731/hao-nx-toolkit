import type { Tree } from '@nx/devkit';
import { scaffoldGeneratedProject } from '../generated-project';
import type { ModelsGeneratorSchema } from './schema';

export default async function modelsGenerator(
  tree: Tree,
  options: ModelsGeneratorSchema,
): Promise<void> {
  await scaffoldGeneratedProject(tree, options, 'models', {
    generate: { models: true },
    'output-options': { 'skip-prune': true },
  });
}
