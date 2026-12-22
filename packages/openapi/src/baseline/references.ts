export function* references(
  document: unknown,
  onInvalid?: (cause: Error) => void,
): Generator<string> {
  const nodes = [document];
  const seen = new Set<object>();
  while (nodes.length > 0) {
    const value = nodes.pop();
    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
      if (
        key === '$ref' ||
        (key === 'externalValue' && typeof child === 'string')
      ) {
        if (
          typeof child !== 'string' ||
          child.length === 0 ||
          child !== child.trim()
        ) {
          const cause = new Error(
            'Invalid $ref. Use a local file or JSON pointer reference.',
          );
          if (!onInvalid) throw cause;
          onInvalid(cause);
          continue;
        }
        yield child;
      } else {
        if (
          key === 'mapping' &&
          'propertyName' in value &&
          child &&
          typeof child === 'object'
        ) {
          for (const target of Object.values(child)) {
            if (typeof target === 'string' && looksLikeReference(target))
              yield target;
          }
        }
        if (key === 'security' && Array.isArray(child)) {
          for (const requirement of child) {
            if (requirement && typeof requirement === 'object') {
              yield* Object.keys(requirement).filter(looksLikeReference);
            }
          }
        }
        nodes.push(child);
      }
    }
  }
}

export function resolvePointer(document: unknown, fragment: string): boolean {
  let pointer: string;
  try {
    pointer = decodeURIComponent(fragment);
  } catch {
    return false;
  }
  if (!pointer) return true;
  if (!pointer.startsWith('/') || /~(?:[^01]|$)/.test(pointer)) return false;
  let current = document;
  for (const token of pointer.slice(1).split('/')) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (
      !current ||
      typeof current !== 'object' ||
      !Object.hasOwn(current, key) ||
      (Array.isArray(current) && !/^(0|[1-9][0-9]*)$/.test(key))
    ) {
      return false;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return true;
}

export function validateSelfContained(document: unknown, source: string): void {
  for (const reference of references(document)) {
    if (!reference.startsWith('#')) {
      throw new Error(
        `${source} must be self-contained. Bundle external reference "${reference}" into the artifact.`,
      );
    }
    if (!resolvePointer(document, reference.slice(1))) {
      throw new Error(
        `${source} has an unresolved local reference "${reference}". Fix the pointer and re-bundle the artifact.`,
      );
    }
  }
}

function looksLikeReference(value: string): boolean {
  return (
    value.startsWith('#') ||
    value.startsWith('data:') ||
    value.includes('/') ||
    /\.(ya?ml|json)$/i.test(value)
  );
}
