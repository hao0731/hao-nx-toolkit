import { join } from 'node:path';
import { collectLocalDocuments } from '../config/sources';
import { validateDocument, withStagedDocuments } from '../tools/parser';
import { resolveAsyncApiTool } from '../tools/resolve';

export async function buildComparisonBundle(
  root: string,
  entry: string,
  read: (path: string) => string | null,
): Promise<string> {
  const documents = collectLocalDocuments(entry, read);
  const bundler = resolveAsyncApiTool(root, '@asyncapi/bundler').load();
  return withStagedDocuments(documents, async (stage) => {
    await validateDocument(
      root,
      entry,
      documents.get(entry),
      join(stage, entry),
    );
    const result = await bundler([join(stage, entry)]);
    const text: unknown = result.yml();
    if (typeof text !== 'string' || !text.trim())
      throw new Error(`Cannot bundle "${entry}".`);
    collectLocalDocuments(entry, (path) => {
      if (path === entry) return text;
      throw new Error(
        `Bundle for "${entry}" references "${path}". Supply a self-contained baselineFile.`,
      );
    });
    await validateDocument(root, entry, text);
    return text;
  });
}
