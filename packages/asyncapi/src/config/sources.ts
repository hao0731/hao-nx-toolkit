import { posix } from 'node:path';
import { relativePath, validateContractFilePath } from '../generators/paths';
import { parseYamlConfig } from './yaml';

export function collectLocalDocuments(
  entry: string,
  read: (path: string) => string | null,
  onReferenceError?: (cause: unknown) => void,
): Map<string, string> {
  const documents = new Map<string, string>();
  function collect(path: string): void {
    if (documents.has(path)) return;
    const source = read(path);
    if (source === null)
      throw new Error(`Missing AsyncAPI document "${path}".`);
    const document = parseYamlConfig(source, path);
    if (path === entry && document.asyncapi !== '3.0.0') {
      throw new Error(`"${entry}" must declare asyncapi: 3.0.0.`);
    }
    documents.set(path, source);
    walk(document, path, new Set());
  }

  function walk(value: unknown, origin: string, seen: Set<object>): void {
    if (value === null || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
      if (key !== '$ref') {
        walk(child, origin, seen);
        continue;
      }
      try {
        collectReference(child, origin);
      } catch (cause) {
        if (!onReferenceError) throw cause;
        onReferenceError(
          cause instanceof URIError
            ? new Error(
                `Invalid percent encoding in reference "${child}" in "${origin}".`,
                { cause },
              )
            : cause,
        );
      }
    }
  }

  function collectReference(child: unknown, origin: string): void {
    if (typeof child !== 'string' || !child)
      throw new Error(`Invalid reference in "${origin}".`);
    const [file] = child.split('#', 1);
    if (!file) return;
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

  collect(entry);
  return documents;
}
