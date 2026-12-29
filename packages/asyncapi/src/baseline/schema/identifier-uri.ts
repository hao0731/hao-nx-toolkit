export function normalizeUriReference(value: string): string {
  const withoutEmptyFragment =
    value.indexOf('#') === value.length - 1 ? value.slice(0, -1) : value;
  return withoutEmptyFragment.replace(/%[\da-f]{2}/gi, (escape) => {
    const character = String.fromCharCode(Number.parseInt(escape.slice(1), 16));
    return /[a-z\d._~-]/i.test(character) ? character : escape.toUpperCase();
  });
}

export function identifierUri(value: unknown, base?: string) {
  if (
    typeof value !== 'string' ||
    /[^a-z\d\-._~:/?#[\]@!$&'()*+,;=%]|%(?![\da-f]{2})/i.test(value)
  ) {
    return undefined;
  }
  try {
    const uri = new URL(normalizeUriReference(value), base);
    // A trailing empty fragment identifies the same resource as no fragment.
    if (!uri.hash) uri.hash = '';
    return uri.href;
  } catch {
    return undefined;
  }
}

// Resolve only the components that cannot depend on an unknown base URI.
export function mayNameResolvedReference(value: unknown, resolved: string) {
  if (typeof value !== 'string') return true;
  const target = new URL(resolved);
  const normalized = normalizeUriReference(value);
  const path = normalized.split(/[?#]/, 1)[0];
  try {
    const candidate = new URL(normalized, target);
    if (candidate.hash && candidate.hash !== target.hash) return false;
    if (
      path.startsWith('//') &&
      (candidate.host !== target.host ||
        candidate.username !== target.username ||
        candidate.password !== target.password)
    )
      return false;
    if (path.startsWith('/') && candidate.pathname !== target.pathname)
      return false;
    if (path && !path.startsWith('/')) {
      const root = `${target.protocol}//example.invalid/`;
      const suffix = new URL(normalized, root).pathname;
      if (!target.pathname.endsWith(suffix)) return false;
    }
    // A path or an explicit query replaces any query from the base.
    return (
      (!path && !normalized.startsWith('?')) ||
      uriQuery(candidate) === uriQuery(target)
    );
  } catch {
    // Some URI schemes do not support relative URLs in the platform parser.
    return true;
  }
}

function uriQuery(uri: URL) {
  const resource = uri.href.split('#', 1)[0];
  const index = resource.indexOf('?');
  return index === -1 ? undefined : resource.slice(index + 1);
}
