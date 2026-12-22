import { posix } from 'node:path';
import { relativePath } from '../generators/paths';
import { parseYamlConfig } from './yaml';

export function collectRulesets(
  entry: string,
  read: (path: string) => string | null,
  onParentError?: (cause: unknown) => void,
): { documents: Map<string, string>; complete: boolean } {
  const documents = new Map<string, string>();
  let complete = true;

  function visit(path: string) {
    if (documents.has(path)) return;
    const source = read(path);
    if (source === null)
      throw new Error('Missing Spectral ruleset "' + path + '".');
    documents.set(path, source);
    if (!/\.(?:ya?ml|json)$/i.test(path)) {
      complete = false;
      return;
    }
    const {
      extends: parents,
      functions,
      functionsDir,
    } = parseYamlConfig(source, path);
    if (functions !== undefined || functionsDir !== undefined) complete = false;
    const extensions =
      parents === undefined ? [] : Array.isArray(parents) ? parents : [parents];
    for (const [index, parent] of extensions.entries()) {
      const reference = Array.isArray(parent) ? parent[0] : parent;
      if (typeof reference !== 'string' || !reference.trim()) {
        complete = false;
        onParentError?.(
          new Error(
            `Invalid Spectral extends entry ${index + 1} in "${path}". Use a ruleset path or preset name.`,
          ),
        );
        continue;
      }
      if (!/^\.\.?\//.test(reference)) {
        complete = false;
        continue;
      }
      try {
        visit(
          relativePath(
            posix.join(posix.dirname(path), reference),
            'Spectral ruleset',
          ),
        );
      } catch (cause) {
        if (!onParentError) throw cause;
        complete = false;
        onParentError(cause);
      }
    }
  }

  visit(entry);
  return { documents, complete };
}
