import { pointer, pointerSegment } from './pointer';

type Document = Record<string, unknown>;

export interface PayloadReferenceDocuments {
  before: Document;
  after: Document;
}

export function localPointer(reference: string): string[] | undefined {
  if (!reference.startsWith('#')) return undefined;
  let fragment: string;
  try {
    fragment = decodeURIComponent(reference.slice(1));
  } catch {
    return undefined;
  }
  if (!fragment.startsWith('/') || /~(?![01])/.test(fragment)) return undefined;
  return fragment.slice(1).split('/').map(pointerSegment);
}

function own(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Document)[key]
    : undefined;
}

export function referenceValue(
  document: Document,
  segments: readonly string[],
) {
  return segments.reduce<unknown>(own, document);
}

/** Identify an entry created or deleted in the source bundle itself. */
export function isComponentMembershipChange(
  documents: PayloadReferenceDocuments,
  section: 'schemas' | 'messages',
  path: string,
  action: 'add' | 'remove' | 'edit',
) {
  const [root, collection, kind, segment, ...rest] = path.split('/');
  if (
    root !== '' ||
    collection !== 'components' ||
    kind !== section ||
    segment === undefined ||
    rest.length ||
    action === 'edit'
  )
    return false;
  const entry = (document: Document) =>
    own(own(own(document, 'components'), section), pointerSegment(segment));
  return action === 'add'
    ? entry(documents.before) === undefined &&
        entry(documents.after) !== undefined
    : entry(documents.before) !== undefined &&
        entry(documents.after) === undefined;
}

/** Trace the payload path through the references present in the bundle. */
export function referencePaths(
  document: Document,
  origin: readonly string[],
  suffix: string,
): string[] {
  const paths: string[] = [];
  const activeReferences = new Set<unknown>();
  const segments = [
    ...origin,
    ...(suffix ? suffix.slice(1).split('/').map(pointerSegment) : []),
  ];

  function walk(
    path: readonly string[],
    remainder: readonly string[],
  ): { value: unknown } | undefined {
    paths.push([...path, ...remainder].map(pointer).join(''));
    let value: unknown = document;
    for (let index = 0; index <= path.length; index++) {
      const ref = own(value, '$ref');
      if (typeof ref === 'string') {
        const target = localPointer(ref);
        if (!target || activeReferences.has(value)) return undefined;
        // Only references used to reach this target are active. A finite
        // suffix can enter the same recursive schema again at a deeper path.
        activeReferences.add(value);
        const resolved = walk(target, [...path.slice(index), ...remainder]);
        activeReferences.delete(value);
        if (!resolved) return undefined;
        value = resolved.value;
      }
      if (index === path.length) return { value };
      value = own(value, path[index]);
    }
    return undefined;
  }

  return walk(segments, []) ? paths : [];
}
