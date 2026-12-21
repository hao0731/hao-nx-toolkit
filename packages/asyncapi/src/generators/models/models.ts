import { addDependenciesToPackageJson, readJson, type Tree } from '@nx/devkit';
import { toolVersions } from '../../tools/versions';
import {
  parseModelConfiguration,
  type ModelConfiguration,
} from '../../config/generated';
import { addGeneratedProject } from '../generated';

type Options = Pick<ModelConfiguration, 'contract' | 'language' | 'package'> &
  Partial<Pick<ModelConfiguration, 'outputDirectory' | 'generatedMode'>> & {
    name: string;
    tags?: string;
    directory?: string;
    consumer?: string;
  };

export default async function models(tree: Tree, options: Options) {
  const name = '@asyncapi/modelina';
  const version = toolVersions[name];
  const { dependencies, devDependencies } = readJson(tree, 'package.json');
  const declared = [dependencies?.[name], devDependencies?.[name]].filter(
    (value) => value !== undefined,
  );
  if (declared.some((value) => value !== version)) {
    throw new Error(
      `${name} requires the pinned version ${version}. Resolve the conflicting version in package.json.`,
    );
  }
  return addGeneratedProject(
    tree,
    options,
    parseModelConfiguration({ ...options, mode: 'models' }),
    declared.length === 0
      ? (candidate) =>
          addDependenciesToPackageJson(candidate, {}, { [name]: version })
      : undefined,
  );
}
