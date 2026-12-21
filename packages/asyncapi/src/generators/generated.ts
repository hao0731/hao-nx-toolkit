import {
  addProjectConfiguration,
  createProjectGraphAsync,
  getProjects,
  readJson,
  readNxJson,
  writeJson,
  type ProjectGraph,
  type Tree,
} from '@nx/devkit';
import { posix } from 'node:path';
import {
  codegenManifest,
  generatedSchema,
  overlaps,
  projectOutput,
  type GeneratedConfiguration,
} from '../config/generated';
import { readAsyncApiPluginOptions, asyncapiPlugin } from '../config/plugin';
import { preflightGeneratedDefaults } from '../config/target-defaults';
import { templateInputs } from '../config/template';
import { codegenTarget } from '../graph/generated';
import { preflightBundle } from './output-preflight';
import { planConnection } from './connect/connect';
import { checkLocation, projectName, relativePath } from './paths';

export async function addGeneratedProject(
  tree: Tree,
  options: {
    name: string;
    directory?: string;
    consumer?: string;
  },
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
  let connect: () => void = () => undefined;
  if (options.consumer !== undefined) {
    const graph = await createProjectGraphAsync();
    connect = planConnection(tree, graph, options.consumer, {
      name,
      outputDirectory: output,
      contract: config.contract,
      additionalProjects: prospectiveTemplateDependencies(
        tree.root,
        config,
        graph,
      ),
    });
  }
  const contents = { $schema: generatedSchema, ...config };
  const existing = projects.get(name);
  if (existing?.root === root && tree.isFile(manifest)) {
    const current = readJson(tree, manifest);
    if (JSON.stringify(current) === JSON.stringify(contents)) {
      connect();
      return;
    }
  }
  if (
    existing ||
    [...projects.values()].some(
      ({ root: other }) => other !== '.' && overlaps(root, other),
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
  const tags = ['scope:shared', 'role:production'];
  const nx = readNxJson(tree) ?? {};
  const inferred = nx.plugins?.some(
    (plugin) =>
      (typeof plugin === 'string' ? plugin : plugin.plugin) === asyncapiPlugin,
  )
    ? readAsyncApiPluginOptions(nx)
    : undefined;
  await preflightBundle(tree, projects, name, root, inferred);
  if (inferred) {
    const templatePackage =
      config.mode === 'template'
        ? posix.join(config.template, 'package.json')
        : undefined;
    const dependencies =
      templatePackage && tree.isFile(templatePackage)
        ? Object.keys(readJson(tree, templatePackage).dependencies ?? {})
        : [];
    preflightGeneratedDefaults(
      nx,
      { name, root, tags },
      inferred,
      output,
      codegenTarget(config, output, inferred, dependencies),
      config.generatedMode === 'committed',
    );
  }
  addProjectConfiguration(tree, name, {
    root,
    projectType: 'library',
    tags,
  });
  writeJson(tree, manifest, contents);
  if (config.generatedMode === 'ephemeral')
    tree.write(
      posix.join(root, '.gitignore'),
      '/' + config.outputDirectory + '/\n',
    );
  connect();
}

/** A new template project has no graph edges yet. Plan the edges that could close a cycle. */
function prospectiveTemplateDependencies(
  workspace: string,
  config: GeneratedConfiguration,
  graph: ProjectGraph,
): string[] {
  if (config.mode !== 'template') return [];
  const inputs = templateInputs(workspace, config.template);
  const roots = Object.values(graph.nodes).sort(
    (a, b) => b.data.root.length - a.data.root.length,
  );
  const dependencies = new Set<string>();
  if (config.modelProject) dependencies.add(config.modelProject);
  for (const file of inputs.files) {
    const owner = roots.find(
      ({ data: { root } }) => root === '.' || file.startsWith(root + '/'),
    );
    if (owner) dependencies.add(owner.name);
  }
  return [...dependencies];
}
