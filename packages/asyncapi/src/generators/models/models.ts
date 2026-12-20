import type { Tree } from '@nx/devkit';
import {
  parseModelConfiguration,
  type ModelConfiguration,
} from '../../config/generated';
import { addGeneratedProject } from '../generated';

type Options = Pick<ModelConfiguration, 'contract' | 'language' | 'package'> &
  Partial<Pick<ModelConfiguration, 'outputDirectory' | 'generatedMode'>> & {
    name: string;
    directory?: string;
  };

export default async function models(tree: Tree, options: Options) {
  addGeneratedProject(
    tree,
    options,
    parseModelConfiguration({ ...options, mode: 'models' }),
  );
}
