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

function pureReference(value: Node): string | undefined {
  return !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    typeof value.$ref === 'string'
    ? value.$ref
    : undefined;
}

function localPointer(ref: string): string[] | undefined {
  if (!ref.startsWith('#/')) return undefined;
  try {
    const pointer = decodeURIComponent(ref.slice(2));
    if (/~(?![01])/.test(pointer)) return undefined;
    return pointer
      .split('/')
      .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
  } catch {
    return undefined;
  }
}

function expandedTarget(
  original: Node,
  expanded: Node,
  ref: string,
): Node | undefined {
  const seen = new Set<Node>();
  let next: string | undefined = ref;
  while (next !== undefined) {
    const segments = localPointer(next);
    // A target underneath an original pure reference can disappear when
    // that reference is restored, even if it exists in the flattened bundle.
    if (!segments || !node(get(original, segments))) return undefined;
    const target = node(get(expanded, segments));
    if (!target || seen.has(target)) return undefined;
    next = pureReference(target);
    if (next === undefined) return target;
    seen.add(target);
  }
  return undefined;
}

/**
 * The bundler expands local references, so parsing the flattened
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
    const ref = pureReference(value);
    if (ref !== undefined) {
      const target = expandedTarget(original, expanded, ref);
      if (target && isDeepStrictEqual(target, get(expanded, path))) {
        references.push({ path, ref });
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
