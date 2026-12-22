import { existsSync } from 'node:fs';
import type { Tree } from '@nx/devkit';
import { resolveWorkspacePath } from '@hao-nx-toolkit/openapi/devkit';
import { isMap, isScalar, parseDocument, visit } from 'yaml';
import { scaffoldGeneratedProject } from '../generated-project';
import type { ServerGeneratorSchema } from './schema';

function validateWithoutModels(tree: Tree, entry: string, strict: boolean) {
  if (strict) {
    throw new Error(
      'Strict Server requires generated models. Use --models=true.',
    );
  }
  if (existsSync(tree.root)) {
    resolveWorkspacePath(tree.root, entry, 'Contract entry');
  }
  const document = parseDocument(tree.read(entry, 'utf-8') ?? '');
  let needsModels =
    document.errors.length > 0 || !isMap(document.get('paths', true));
  // Parameters may reference generated types, and external path items can
  // introduce parameters that are absent from the entry file.
  visit(document, {
    Alias() {
      needsModels = true;
      return visit.BREAK;
    },
    Pair(_, { key }) {
      if (
        isScalar(key) &&
        (key.value === '$ref' || key.value === 'parameters')
      ) {
        needsModels = true;
        return visit.BREAK;
      }
      return undefined;
    },
  });
  if (needsModels) {
    throw new Error(
      `Cannot prove --models=false is safe for "${entry}". It requires a non-strict server with an inline contract without references or parameters. Use --models=true.`,
    );
  }
}

export default async function serverGenerator(
  tree: Tree,
  options: ServerGeneratorSchema,
): Promise<void> {
  const framework = options.framework ?? 'chi';
  if (
    framework !== 'chi' &&
    framework !== 'std-http' &&
    framework !== 'echo5'
  ) {
    throw new Error('framework must be chi, std-http, or echo5.');
  }
  const strict = options.strict ?? true;
  const models = options.models ?? true;
  if (typeof models !== 'boolean' || typeof strict !== 'boolean') {
    throw new Error('models and strict must be booleans.');
  }
  await scaffoldGeneratedProject(
    tree,
    options,
    'server',
    {
      generate: {
        models,
        [`${framework}-server`]: true,
        'strict-server': strict,
      },
    },
    models ? undefined : (entry) => validateWithoutModels(tree, entry, strict),
  );
}
