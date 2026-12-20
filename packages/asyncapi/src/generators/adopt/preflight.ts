import type { Tree } from '@nx/devkit';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { parseYamlConfig } from '../../config/yaml';
import { resolveAsyncApiTool } from '../../tools/resolve';
import {
  checkLocation,
  relativePath,
  validateContractFilePath,
} from '../paths';

function collectLocalDocuments(tree: Tree, entry: string): Map<string, string> {
  const documents = new Map<string, string>();
  const seen = new Set<object>();
  function collect(path: string): void {
    if (documents.has(path)) return;
    checkLocation(tree, path);
    const source = tree.read(path, 'utf8');
    if (source === null)
      throw new Error(`Missing AsyncAPI document "${path}".`);
    const document = parseYamlConfig(source, path);
    if (path === entry && document.asyncapi !== '3.0.0') {
      throw new Error(`"${entry}" must declare asyncapi: 3.0.0.`);
    }
    documents.set(path, source);
    walk(document, path);
  }

  function walk(value: unknown, origin: string): void {
    if (value === null || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
      if (key !== '$ref') {
        walk(child, origin);
        continue;
      }
      if (typeof child !== 'string' || !child)
        throw new Error(`Invalid reference in "${origin}".`);
      const [file] = child.split('#', 1);
      if (!file) continue;
      const decoded = decodeURIComponent(file);
      if (
        decoded.includes('?') ||
        decoded.includes('#') ||
        decoded.startsWith('/') ||
        /[\\:]/.test(decoded) ||
        decoded.includes('\0')
      ) {
        throw new Error(
          `Unsupported reference "${child}" in "${origin}". Use a relative YAML or JSON file.`,
        );
      }
      const path = relativePath(
        posix.join(posix.dirname(origin), decoded),
        'reference',
      );
      collect(validateContractFilePath(path));
    }
  }

  collect(entry);
  return documents;
}

export async function validateAdoption(
  tree: Tree,
  entry: string,
): Promise<void> {
  const documents = collectLocalDocuments(tree, entry);
  const { Parser } = resolveAsyncApiTool(tree.root, '@asyncapi/parser').load();
  const root = await mkdtemp(join(tmpdir(), 'asyncapi-adopt-'));
  try {
    for (const [file, contents] of documents) {
      const destination = join(root, file);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, contents);
    }
    const parsed = await new Parser().parse(documents.get(entry), {
      source: join(root, entry),
    });
    if (!parsed.document) {
      const diagnostics = parsed.diagnostics as Array<{
        path?: unknown[];
        message: string;
      }>;
      throw new Error(
        `Invalid AsyncAPI contract "${entry}": ${diagnostics.map(({ path, message }) => `${path?.join('.') || entry}: ${message}`).join('\n')}`,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
