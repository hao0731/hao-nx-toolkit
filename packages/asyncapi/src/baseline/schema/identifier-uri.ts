export function normalizeUriReference(value: string): string {
  const withoutEmptyFragment =
    value.indexOf('#') === value.length - 1 ? value.slice(0, -1) : value;
  return withoutEmptyFragment.replace(/%[\da-f]{2}/gi, (escape) => {
    const character = String.fromCharCode(Number.parseInt(escape.slice(1), 16));
    return /[a-z\d._~-]/i.test(character) ? character : escape.toUpperCase();
  });
}

export function isUriReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !/[^a-z\d\-._~:/?#[\]@!$&'()*+,;=%]|%(?![\da-f]{2})/i.test(value)
  );
}

export function identifierUri(value: unknown, base?: string) {
  if (!isUriReference(value)) return undefined;
  try {
    const uri = urlWithNormalizedHost(normalizeUriReference(value), base);
    // A trailing empty fragment identifies the same resource as no fragment.
    if (!uri.hash) uri.hash = '';
    return uri.href;
  } catch {
    return undefined;
  }
}

function urlWithNormalizedHost(value: string, base?: string | URL) {
  const uri = new URL(value, base);
  // The platform parser preserves hostname case for non-special schemes.
  const host = normalizeHost(uri.hostname);
  if (host !== uri.hostname) uri.hostname = host;
  return uri;
}

export type RelativeResource = {
  authority?: string;
  path?: string;
  query?: string;
};

// Retain the parts that depend on the unknown document URI symbolically.
// A network path replaces the authority, and an absolute path replaces only
// the path and query. Neither establishes a scheme.
export function relativeResource(
  value: unknown,
  base?: RelativeResource,
): RelativeResource | undefined {
  if (!isUriReference(value) || /^[^/?]*:/.test(value)) return undefined;
  const separator = value.indexOf('?');
  const path = separator < 0 ? value : value.slice(0, separator);
  const query = separator < 0 ? undefined : value.slice(separator + 1);

  if (path.startsWith('//')) {
    const pathStart = path.indexOf('/', 2);
    const authority = pathStart < 0 ? path.slice(2) : path.slice(2, pathStart);
    if (!authority) return undefined;
    return {
      authority: normalizeAuthority(authority),
      path: pathStart < 0 ? '' : normalizeRelativePath(path.slice(pathStart)),
      query,
    };
  }
  if (!path) return { ...base, query };

  const parent = base?.path ?? '';
  const directory =
    parent.slice(0, parent.lastIndexOf('/') + 1) ||
    (base?.authority ? '/' : '');
  return {
    authority: base?.authority,
    path: normalizeRelativePath(path.startsWith('/') ? path : directory + path),
    query,
  };
}

function normalizeAuthority(authority: string) {
  const parts = /^([^@]*@)?(\[[^\]]+\]|[^:[\]@]*)(:\d*)?$/.exec(authority);
  if (!parts) return authority;
  const [, userInfo = '', host, port = ''] = parts;
  return userInfo + normalizeHost(host) + port;
}

function normalizeHost(host: string) {
  return host.replace(/%[\da-f]{2}|[a-z]/gi, (part) =>
    part.startsWith('%') ? part : part.toLowerCase(),
  );
}

function normalizeRelativePath(path: string) {
  const rooted = path.startsWith('/');
  const segments = (rooted ? path.slice(1) : path).split('/');
  const normalized: string[] = [];
  for (const [index, segment] of segments.entries()) {
    if (segment === '..') {
      const previous = normalized.at(-1);
      if (previous !== undefined && previous !== '..') normalized.pop();
      else if (!rooted) normalized.push(segment);
    } else if (segment !== '.') {
      normalized.push(segment);
      continue;
    }
    if (index === segments.length - 1) normalized.push('');
  }
  const suffix = normalized.join('/');
  if (rooted) return '/' + suffix;
  // Keep an empty relative directory distinct from the unknown document path,
  // and keep repeated slashes from turning a relative path into a rooted one.
  return !suffix || suffix.startsWith('/') ? './' + suffix : suffix;
}

// Resolve only the components that cannot depend on an unknown base URI.
export function mayNameResolvedReference(value: unknown, resolved: string) {
  if (typeof value !== 'string') return true;
  const target = new URL(resolved);
  const normalized = normalizeUriReference(value);
  const path = normalized.split(/[?#]/, 1)[0];
  try {
    const candidate = urlWithNormalizedHost(normalized, target);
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
