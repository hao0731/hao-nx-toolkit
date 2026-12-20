import {
  addProjectConfiguration,
  getProjects,
  readJson,
  writeJson,
  type Tree,
} from '@nx/devkit';
import { posix } from 'node:path';
import {
  codegenManifest,
  generatedSchema,
  parseModelConfiguration,
  projectOutput,
  type ModelConfiguration,
} from '../../config/generated';
import { checkLocation, projectName, relativePath } from '../paths';

type Options = Pick<ModelConfiguration, 'contract' | 'language' | 'package'> &
  Partial<Pick<ModelConfiguration, 'outputDirectory' | 'generatedMode'>> & {
    name: string;
    directory?: string;
  };

export default async function models(tree: Tree, options: Options) {
  const name = projectName(options.name);
  const root = relativePath(
    options.directory ?? 'libs/generated/asyncapi/' + name,
    'directory',
  );
  const config = parseModelConfiguration({ ...options, mode: 'models' });
  const output = projectOutput(root, config);
  const manifest = posix.join(root, codegenManifest);
  const project = posix.join(root, 'project.json');
  for (const path of [root, manifest, project, output])
    checkLocation(tree, path);

  const projects = getProjects(tree);
  if (!projects.get(config.contract)?.metadata?.asyncapi) {
    throw new Error(
      'Project "' + config.contract + '" must declare metadata.asyncapi.',
    );
  }
  const contents = { $schema: generatedSchema, ...config };
  const existing = projects.get(name);
  if (existing?.root === root && tree.isFile(manifest)) {
    const current = readJson(tree, manifest);
    if (JSON.stringify(current) === JSON.stringify(contents)) return;
  }
  if (
    existing ||
    [...projects.values()].some(
      ({ root: other }) => other === root || other.startsWith(root + '/'),
    ) ||
    tree.exists(root) ||
    tree.children(root).length
  ) {
    throw new Error(
      'Cannot create AsyncAPI models project "' +
        name +
        '" because its name or directory is in use.',
    );
  }
  addProjectConfiguration(tree, name, {
    root,
    projectType: 'library',
    tags: ['scope:shared', 'role:production'],
  });
  writeJson(tree, manifest, contents);
  if (config.generatedMode === 'ephemeral')
    tree.write(
      posix.join(root, '.gitignore'),
      '/' + config.outputDirectory + '/\n',
    );
}
