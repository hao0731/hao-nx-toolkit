import { posix } from 'node:path';
import { relativePath } from '../generators/paths';
import { parseYamlConfig } from './yaml';

export function collectRulesets(
  entry: string,
  read: (path: string) => string | null,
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
    for (const parent of parents === undefined
      ? []
      : Array.isArray(parents)
        ? parents
        : [parents]) {
      const reference = Array.isArray(parent) ? parent[0] : parent;
      if (typeof reference !== 'string' || !/^\.\.?\//.test(reference)) {
        complete = false;
        continue;
      }
      visit(
        relativePath(
          posix.join(posix.dirname(path), reference),
          'Spectral ruleset',
        ),
      );
    }
  }

  visit(entry);
  return { documents, complete };
}
