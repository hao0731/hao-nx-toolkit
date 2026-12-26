import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveAsyncApiTool } from './resolve';

export async function validateDocument(
  workspace: string,
  entry: string,
  text: string | undefined,
  source?: string,
): Promise<{ json(): Record<string, unknown> }> {
  if (text === undefined)
    throw new Error(`Missing AsyncAPI document "${entry}".`);
  const { Parser } = resolveAsyncApiTool(workspace, '@asyncapi/parser').load();
  const parsed = await new Parser().parse(
    text,
    source ? { source } : undefined,
  );
  if (!parsed.document) {
    const diagnostics = parsed.diagnostics as Array<{
      path?: Array<string | number>;
      message: string;
    }>;
    throw new Error(
      `Invalid AsyncAPI contract "${entry}":\n${diagnostics.map(({ path, message }) => `${path?.join('.') || entry}: ${message}`).join('\n')}`,
    );
  }
  return parsed.document;
}

export async function withStagedDocuments<T>(
  documents: Map<string, string>,
  action: (directory: string) => Promise<T>,
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'asyncapi-sources-'));
  try {
    for (const [file, contents] of documents) {
      const destination = join(root, file);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, contents);
    }
    return await action(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
