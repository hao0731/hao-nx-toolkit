import type { ExecutorContext } from '@nx/devkit';
import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import {
  codegenManifest,
  parseGeneratedConfiguration,
  projectOutput,
} from '../../config/generated';
import { workspacePath } from '../../config/files';
import { resolveAsyncApiContract } from '../../devkit';
import { renderModels } from '../../tools/models';
import { renderTemplate } from '../../tools/template';
import { publishModels } from './publish';

export async function readCodegen(root: string, projectRoot: string) {
  const text = await readFile(
    workspacePath(
      root,
      'codegen manifest',
      posix.join(projectRoot, codegenManifest),
    ),
    'utf8',
  );
  const config = parseGeneratedConfiguration(JSON.parse(text));
  return { text, config, output: projectOutput(projectRoot, config) };
}

export default async function codegen(
  _options: Record<string, never>,
  context: ExecutorContext,
) {
  const project = context.projectGraph.nodes[context.projectName ?? ''];
  if (!project) throw new Error('Choose an AsyncAPI generated project.');
  const { config, output } = await readCodegen(context.root, project.data.root);
  const { bundle } = resolveAsyncApiContract(
    context.projectGraph,
    config.contract,
  );
  await publishModels(context.root, output, async () => {
    const source = await readFile(
      workspacePath(context.root, 'AsyncAPI bundle', bundle.output),
      'utf8',
    );
    return config.mode === 'template'
      ? renderTemplate(context.root, source, config)
      : renderModels(context.root, source, config);
  });
  return { success: true };
}
