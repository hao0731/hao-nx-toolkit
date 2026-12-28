import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import { parseYamlConfig } from './yaml';

type Node = Record<string, unknown> | unknown[];

function node(value: unknown): Node | undefined {
  return value !== null && typeof value === 'object'
    ? (value as Node)
    : undefined;
}

function get(root: Node, path: (string | number)[]): unknown {
  return path.reduce<unknown>((parent, key) => {
    const document = node(parent);
    return document && Object.hasOwn(document, key)
      ? (document as Record<string, unknown>)[key]
      : undefined;
  }, root);
}

/**
 * The bundler expands local component references, so parsing the flattened
 * document loses the identity needed to recognize duplicate native edits.
 * Restore a reference only where the original document proves it existed and
 * the bundle still contains the exact expanded target.
 */
export function preserveComponentReferences(
  source: string,
  bundle: string,
  entry: string,
) {
  const original = parseYamlConfig(source, entry);
  const expanded = parseYamlConfig(bundle, entry);
  const references: { path: (string | number)[]; ref: string }[] = [];

  function visit(value: Node, path: (string | number)[], ancestors: Node[]) {
    if (ancestors.includes(value)) return;
    const next = [...ancestors, value];
    if (
      !Array.isArray(value) &&
      Object.keys(value).length === 1 &&
      typeof value.$ref === 'string' &&
      /^#\/components\/(messages|schemas)\/.+/.test(value.$ref)
    ) {
      const segments = decodeURIComponent(value.$ref.slice(2))
        .split('/')
        .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
      const target = get(expanded, segments);
      if (node(target) && isDeepStrictEqual(target, get(expanded, path))) {
        references.push({ path, ref: value.$ref });
      }
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      const object = node(child);
      if (object)
        visit(
          object,
          [...path, Array.isArray(value) ? Number(key) : key],
          next,
        );
    }
  }

  visit(original, [], []);
  if (!references.length) return bundle;
  const document = parseDocument(bundle);
  for (const { path, ref } of references) document.setIn(path, { $ref: ref });
  return document.toString();
}
