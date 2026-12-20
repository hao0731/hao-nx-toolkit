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
  projectOutput,
  type GeneratedConfiguration,
} from '../config/generated';
import { checkLocation, projectName, relativePath } from './paths';

export function addGeneratedProject(
  tree: Tree,
  options: { name: string; directory?: string },
  config: GeneratedConfiguration,
) {
  const name = projectName(options.name);
  const root = relativePath(
    options.directory ?? 'libs/generated/asyncapi/' + name,
    'directory',
  );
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
      'Cannot create AsyncAPI generated project "' +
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
