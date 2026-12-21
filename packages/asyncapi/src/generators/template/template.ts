import { getProjects, readJson, type Tree } from '@nx/devkit';
import { posix } from 'node:path';
import {
  codegenManifest,
  parseGeneratedConfiguration,
  type TemplateConfiguration,
} from '../../config/generated';
import { validateTemplateParameters } from '../../config/template';
import { addGeneratedProject } from '../generated';
import { checkLocation } from '../paths';

type Options = Pick<
  TemplateConfiguration,
  'contract' | 'template' | 'modelProject'
> &
  Partial<Pick<TemplateConfiguration, 'outputDirectory' | 'generatedMode'>> & {
    name: string;
    tags?: string;
    directory?: string;
    consumer?: string;
    parameters?: string;
  };

export default async function template(tree: Tree, options: Options) {
  let parameters: unknown;
  try {
    parameters = JSON.parse(options.parameters ?? '{}');
  } catch (cause) {
    throw new Error('Provide --parameters as a JSON object.', { cause });
  }
  const config = parseGeneratedConfiguration({
    ...options,
    mode: 'template',
    parameters,
  });
  if (config.mode !== 'template')
    throw new Error('Expected a template configuration.');
  if (config.modelProject) {
    const models = getProjects(tree).get(config.modelProject);
    const manifest = models && posix.join(models.root, codegenManifest);
    if (!manifest || !tree.isFile(manifest))
      throw new Error('Choose an existing AsyncAPI Go models project.');
    checkLocation(tree, manifest);
    const model = parseGeneratedConfiguration(readJson(tree, manifest));
    if (
      model.mode !== 'models' ||
      model.language !== 'go' ||
      model.contract !== config.contract
    ) {
      throw new Error(
        'The modelProject must generate Go models from the same contract.',
      );
    }
  }
  const entry = posix.join(config.template, 'template.cjs');
  const schema = posix.join(config.template, 'parameters.schema.json');
  for (const file of [entry, schema]) {
    checkLocation(tree, file);
    if (!tree.isFile(file))
      throw new Error('Missing AsyncAPI template file ' + file + '.');
  }
  validateTemplateParameters(
    JSON.parse(tree.read(schema, 'utf8') ?? ''),
    config.parameters,
  );
  await addGeneratedProject(tree, options, config);
}
