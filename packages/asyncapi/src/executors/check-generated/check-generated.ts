import type { ExecutorContext } from '@nx/devkit';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { workspacePath } from '../../config/files';
import { readAsyncApiPluginOptions } from '../../config/plugin';
import { prepareGeneration } from '../codegen/codegen';
import { generatedFileBytes } from '../codegen/publish';

async function scanOutput(root: string) {
  const files = new Map<string, Buffer | undefined>();
  async function visit(directory: string) {
    const dir = join(root, directory);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = directory + entry.name;
      if (entry.isDirectory()) await visit(name + '/');
      else
        files.set(
          name,
          entry.isFile() ? await readFile(join(root, name)) : undefined,
        );
    }
  }
  const stat = await lstat(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (stat && !stat.isDirectory())
    throw new Error('AsyncAPI generated output must be a directory: ' + root);
  if (stat) await visit('');
  return files;
}

export default async function checkGenerated(
  _options: Record<string, never>,
  context: ExecutorContext,
) {
  const { config, output, render } = await prepareGeneration(context);
  if (config.generatedMode !== 'committed')
    throw new Error(
      'AsyncAPI drift checking requires generatedMode: committed.',
    );
  const expected = await render();
  const actual = await scanOutput(
    workspacePath(context.root, 'model output', output),
  );
  const differences: string[] = [];
  for (const name of [
    ...new Set([...expected.keys(), ...actual.keys()]),
  ].sort()) {
    const content = expected.get(name);
    const current = actual.get(name);
    if (content === undefined)
      differences.push('Unexpected: ' + JSON.stringify(name));
    else if (!actual.has(name))
      differences.push('Missing: ' + JSON.stringify(name));
    else if (!current?.equals(generatedFileBytes(content)))
      differences.push('Modified: ' + JSON.stringify(name));
  }
  if (!differences.length) return { success: true };
  const { codegenTargetName } = readAsyncApiPluginOptions(
    context.nxJsonConfiguration,
  );
  console.error(
    [
      'AsyncAPI generated output differs from fresh output in ' + output,
      ...differences,
      'Move any unmanaged files out of the generated output directory.',
      'Run nx run ' +
        context.projectName +
        ':' +
        codegenTargetName +
        ', then commit the generated changes.',
    ].join('\n'),
  );
  return { success: false };
}
