import { workspaceRoot, type CustomHasher } from '@nx/devkit';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, posix } from 'node:path';
import { readCodegen } from './codegen';
import { assertManagedOutput } from './publish';
import { resolveTemplateModules, templateInputs } from '../../config/template';
import { resolveAsyncApiTool } from '../../tools/resolve';

const hasher: CustomHasher = async (task, context) => {
  const project = context.projectGraph.nodes[task.target.project];
  const { text, output, config } = await readCodegen(
    workspaceRoot,
    project.data.root,
  );
  await assertManagedOutput(workspaceRoot, output);
  const hash = createHash('sha256').update(text);
  if (config.mode === 'template') {
    const { files, dependencies } = templateInputs(
      workspaceRoot,
      config.template,
    );
    for (const file of files) {
      const bytes = await readFile(join(workspaceRoot, file));
      hash.update(JSON.stringify([file, bytes.length])).update(bytes);
    }
    const entry = join(
      workspaceRoot,
      posix.join(config.template, 'template.cjs'),
    );
    for (const dependency of resolveTemplateModules(entry, dependencies)) {
      hash.update(dependency.name);
      for (const path of [dependency.manifest, dependency.moduleEntry]) {
        const bytes = await readFile(path);
        hash.update(JSON.stringify(bytes.length)).update(bytes);
      }
    }
  } else {
    await hashModelina(hash);
  }
  const base = await context.hasher.hashTask(
    task,
    context.taskGraph,
    process.env,
  );
  return { ...base, value: hash.update(base.value).digest('hex') };
};

async function hashModelina(hash: ReturnType<typeof createHash>) {
  resolveAsyncApiTool(workspaceRoot, '@asyncapi/modelina');
  const fromWorkspace = createRequire(join(workspaceRoot, 'package.json'));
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
}

export default hasher;
