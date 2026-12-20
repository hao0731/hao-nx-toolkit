import { workspaceRoot, type CustomHasher } from '@nx/devkit';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { readModels } from './codegen';
import { assertManagedOutput } from './publish';
import { resolveAsyncApiTool } from '../../tools/resolve';

const hasher: CustomHasher = async (task, context) => {
  const project = context.projectGraph.nodes[task.target.project];
  const { text, output } = await readModels(workspaceRoot, project.data.root);
  await assertManagedOutput(workspaceRoot, output);
  resolveAsyncApiTool(workspaceRoot, '@asyncapi/modelina');
  const fromWorkspace = createRequire(join(workspaceRoot, 'package.json'));
  const hash = createHash('sha256').update(text);
  const entry = fromWorkspace.resolve('@asyncapi/modelina');
  async function hashModule(path: string) {
    const entries = await readdir(path, { withFileTypes: true });
    for (const file of entries.sort((a, b) =>
      a.name < b.name ? -1 : a.name === b.name ? 0 : 1,
    )) {
      const next = join(path, file.name);
      if (file.isDirectory()) await hashModule(next);
      else if (file.isFile() && file.name.endsWith('.js')) {
        const bytes = await readFile(next);
        hash.update(JSON.stringify([file.name, bytes.length])).update(bytes);
      }
    }
  }
  await hashModule(dirname(entry));
  const base = await context.hasher.hashTask(
    task,
    context.taskGraph,
    process.env,
  );
  return { ...base, value: hash.update(base.value).digest('hex') };
};

export default hasher;
