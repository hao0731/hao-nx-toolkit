import { pointer } from '../pointer';

type Document = Record<string, unknown>;

// The parser dereferences local links, which can produce object cycles. Keep
// the original graph for semantic analysis and project only native diff input.
export function nativeDocument(document: Document): Document {
  const active = new Map<object, string>();
  const unchanged = new WeakSet<object>();

  function project(value: unknown, path: string): unknown {
    if (!value || typeof value !== 'object' || unchanged.has(value))
      return value;
    const target = active.get(value);
    if (target !== undefined) return { $ref: '#' + target };

    active.set(value, path);
    let changed = false;
    const entries = Object.entries(value).map(([key, child]) => {
      const projected = project(child, path + pointer(key));
      changed ||= projected !== child;
      return [key, projected] as const;
    });
    active.delete(value);

    if (changed) {
      return Array.isArray(value)
        ? entries.map(([, child]) => child)
        : Object.fromEntries(entries);
    }
    unchanged.add(value);
    return value;
  }

  return project(document, '') as Document;
}
