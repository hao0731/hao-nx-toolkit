import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { workspacePath } from '../config/files';
import type { TemplateConfiguration } from '../config/generated';
import {
  resolveTemplateModules,
  templateInputs,
  validateTemplateParameters,
} from '../config/template';
import { parseYamlConfig } from '../config/yaml';
import { relativePath } from '../generators/paths';

export async function renderTemplate(
  root: string,
  source: string,
  config: TemplateConfiguration,
) {
  const { dependencies } = templateInputs(root, config.template);
  const file = (name: string) =>
    workspacePath(root, 'AsyncAPI template', posix.join(config.template, name));
  const schema = JSON.parse(
    await readFile(file('parameters.schema.json'), 'utf8'),
  );
  validateTemplateParameters(schema, config.parameters);
  const entry = file('template.cjs');
  const localRequire = createRequire(entry);
  resolveTemplateModules(entry, dependencies);
  const render: unknown = localRequire(entry);
  if (typeof render !== 'function')
    throw new Error('AsyncAPI template.cjs must export a render function.');
  const result: unknown = await render(
    parseYamlConfig(source, 'AsyncAPI bundle'),
    config.parameters,
  );
  if (
    !result ||
    typeof result !== 'object' ||
    Array.isArray(result) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(result))
  ) {
    throw new Error(
      'AsyncAPI template must return an object mapping output paths to source text.',
    );
  }
  const output = new Map<string, string>();
  const paths = new Set<string>();
  for (const [path, text] of Object.entries(result)) {
    const relative = relativePath(
      path,
      'AsyncAPI template output ' + JSON.stringify(path),
    );
    if (
      relative !== path ||
      paths.has(path.toLowerCase()) ||
      !/^(?:[a-zA-Z0-9_-]+\/)*(?:[a-zA-Z0-9_-]+\.)+(?:go|java)$/.test(path) ||
      typeof text !== 'string' ||
      !text.trim()
    ) {
      throw new Error('Invalid or duplicate AsyncAPI template output: ' + path);
    }
    paths.add(path.toLowerCase());
    output.set(path, text);
  }
  if (!output.size)
    throw new Error('AsyncAPI template returned no source files.');
  return output;
}
