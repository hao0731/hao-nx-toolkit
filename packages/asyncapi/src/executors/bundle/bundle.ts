import type { PromiseExecutor } from '@nx/devkit';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { validateDocument, withStagedDocuments } from '../../tools/parser';
import { resolveAsyncApiTool } from '../../tools/resolve';
import { assertBundleOutputPath, relativePath } from '../../generators/paths';
import { preserveComponentReferences } from '../../config/preserve-component-references';
import { collectLocalDocuments } from '../../config/sources';
import { contractFiles, workspacePath } from '../contract';

interface BundleOptions {
  output?: string;
}

const bundle: PromiseExecutor<BundleOptions> = async ({ output }, context) => {
  const { name, entry, documents, projectRoot, ruleset } =
    contractFiles(context);
  const relative = relativePath(
    output ?? `dist/contracts/asyncapi/${name}/asyncapi.yaml`,
    'bundle output',
  );
  assertBundleOutputPath(relative);
  const inferred =
    context.targetName &&
    context.projectGraph.nodes[name]?.data.targets?.[context.targetName];
  if (inferred && inferred.options?.output !== relative) {
    throw new Error(
      'Set bundleDirectory in nx.json to change the inferred AsyncAPI bundle output.',
    );
  }
  const destination = workspacePath(context.root, 'bundle output', relative);
  if (!/\.ya?ml$/i.test(relative)) {
    throw new Error('Bundle output must be a workspace-relative YAML file.');
  }
  const inputs = [...documents.keys()];
  if (typeof ruleset === 'string') {
    inputs.push(posix.join(projectRoot, relativePath(ruleset, 'ruleset')));
  }
  const normalizedOutput = relative.toLowerCase();
  if (
    inputs.some((file) => {
      const input = file.toLowerCase();
      return (
        input === normalizedOutput || input.startsWith(normalizedOutput + '/')
      );
    })
  ) {
    throw new Error(`Bundle output "${relative}" overlaps an AsyncAPI input.`);
  }

  const build = resolveAsyncApiTool(context.root, '@asyncapi/bundler').load();
  const yaml = await withStagedDocuments(documents, async (root) => {
    const result = await build([join(root, entry)]);
    const bundled: unknown = result.yml();
    if (typeof bundled !== 'string' || !bundled.trim()) {
      throw new Error(`AsyncAPI bundler did not produce YAML for "${entry}".`);
    }
    const source = documents.get(entry);
    if (source === undefined)
      throw new Error(`Missing AsyncAPI document "${entry}".`);
    const text = preserveComponentReferences(source, bundled, entry);
    collectLocalDocuments(relative, (file) => {
      if (file === relative) return text;
      throw new Error(
        `AsyncAPI bundle for "${entry}" still references "${file}".`,
      );
    });
    await validateDocument(context.root, relative, text);
    return text;
  });

  const parent = dirname(destination);
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(join(parent, '.asyncapi-bundle-'));
  try {
    const temporary = join(stage, 'asyncapi.yaml');
    await writeFile(temporary, yaml, { flag: 'wx' });
    workspacePath(context.root, 'bundle output', relative);
    await rename(temporary, destination);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return { success: true };
};

export default bundle;
