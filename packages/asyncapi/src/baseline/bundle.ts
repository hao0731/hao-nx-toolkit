import { join } from 'node:path';
import { preserveComponentReferences } from '../config/preserve-component-references';
import { collectLocalDocuments } from '../config/sources';
import { parseYamlConfig } from '../config/yaml';
import { validateDocument, withStagedDocuments } from '../tools/parser';
import { resolveAsyncApiTool } from '../tools/resolve';

export async function parseComparisonBundle(
  root: string,
  entry: string,
  text: string,
) {
  const parsed = await validateDocument(root, entry, text);
  return {
    text,
    document: parsed.json(),
    references: parseYamlConfig(text, entry),
  };
}

export type ComparisonBundle = Awaited<
  ReturnType<typeof parseComparisonBundle>
>;

export async function buildComparisonBundle(
  root: string,
  entry: string,
  read: (path: string) => string | null,
) {
  const documents = collectLocalDocuments(entry, read);
  const source = documents.get(entry);
  if (source === undefined)
    throw new Error(`Missing AsyncAPI document "${entry}".`);
  const bundler = resolveAsyncApiTool(root, '@asyncapi/bundler').load();
  return withStagedDocuments(documents, async (stage) => {
    await validateDocument(root, entry, source, join(stage, entry));
    const result = await bundler([join(stage, entry)]);
    const bundled: unknown = result.yml();
    if (typeof bundled !== 'string' || !bundled.trim())
      throw new Error(`Cannot bundle "${entry}".`);
    const text = preserveComponentReferences(source, bundled, entry);
    collectLocalDocuments(entry, (path) => {
      if (path === entry) return text;
      throw new Error(
        `Bundle for "${entry}" references "${path}". Supply a self-contained baselineFile.`,
      );
    });
    return parseComparisonBundle(root, entry, text);
  });
}
