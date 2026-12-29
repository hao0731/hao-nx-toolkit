import { pointer } from '../pointer';

type Schema = Record<string, unknown>;

const maxSchemaNodes = 8192;

function record(value: unknown): Schema | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Schema)
    : undefined;
}

const singleSchemas = [
  'additionalItems',
  'additionalProperties',
  'contains',
  'propertyNames',
  'not',
  'if',
  'then',
  'else',
];
const schemaArrays = ['items', 'allOf', 'anyOf', 'oneOf'];
const schemaMaps = [
  'properties',
  'patternProperties',
  'definitions',
  'dependencies',
];

// Visit schema positions only. A "$ref" key in a property map or example is data.
function* children(
  schema: Schema,
): Iterable<{ value: unknown; key: string; member?: string }> {
  for (const key of singleSchemas) yield { key, value: schema[key] };
  for (const key of schemaArrays) {
    const value = schema[key];
    if (Array.isArray(value)) {
      for (const [i, child] of value.entries())
        yield { key, member: String(i), value: child };
    } else yield { key, value };
  }
  for (const key of schemaMaps) {
    for (const [member, value] of Object.entries(record(schema[key]) ?? {}))
      yield { key, member, value };
  }
}

type Identifier = { value: unknown; uri?: string };
type Reference = { value: unknown; uri?: string; relative: boolean };
type SchemaPosition = { schema: Schema; path: string; base?: string };

function referenceKeywords(value: unknown) {
  const identifiers = new Map<string, Identifier>();
  const references = new Map<string, Reference>();
  let remaining = maxSchemaNodes;
  const pending: (SchemaPosition | { leave: Schema })[] = [];
  const active = new WeakSet<Schema>();

  function enqueue(value: unknown, path: string, base?: string) {
    const schema = record(value);
    if (!schema || active.has(schema)) return true;
    if (--remaining < 0) return false;
    pending.push({ schema, path, base });
    return true;
  }

  enqueue(value, '');
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    if ('leave' in entry) {
      active.delete(entry.leave);
      continue;
    }
    const { schema, path } = entry;
    if (Object.hasOwn(schema, '$ref')) {
      const absolute = identifierUri(schema.$ref);
      references.set(path, {
        value: schema.$ref,
        uri: absolute ?? identifierUri(schema.$ref, entry.base),
        relative: absolute === undefined,
      });
      continue;
    }
    active.add(schema);
    pending.push({ leave: schema });
    let base = entry.base;
    if (Object.hasOwn(schema, '$id')) {
      base = identifierUri(schema.$id, base);
      identifiers.set(path, { value: schema.$id, uri: base });
    }
    for (const { key, member, value } of children(schema)) {
      const childPath =
        path + pointer(key) + (member === undefined ? '' : pointer(member));
      if (!enqueue(value, childPath, base))
        return { identifiers, references, complete: false };
    }
  }
  return { identifiers, references, complete: true };
}

function* schemaScopes(path: string): Iterable<string> {
  for (let scope = path; ; scope = scope.slice(0, scope.lastIndexOf('/'))) {
    yield scope;
    if (!scope) return;
  }
}

function indexReferences(
  pairs: readonly (readonly [
    ReadonlyMap<string, Reference>,
    ReadonlyMap<string, Reference>,
  ])[],
) {
  const paths = new Set<string>();
  const relativeScopes = new Set<string>();
  const uris = new Set<string>();
  const resources = new Set<string>();
  let unresolvedResource = false;
  let unresolvedFragment = false;

  for (const [before, after] of pairs) {
    for (const [current, other] of [
      [before, after],
      [after, before],
    ] as const) {
      for (const [path, ref] of current) {
        paths.add(path);
        if (ref.uri) {
          uris.add(ref.uri);
          resources.add(ref.uri.split('#', 1)[0]);
        } else if (
          typeof ref.value === 'string' &&
          ref.value.startsWith('#') &&
          ref.value.length > 1
        ) {
          unresolvedFragment = true;
        } else {
          unresolvedResource = true;
        }
        // A nested absolute identifier can keep the target stable even
        // when an outer identifier changes.
        if (ref.relative && (!ref.uri || ref.uri !== other.get(path)?.uri)) {
          for (const scope of schemaScopes(path)) {
            if (relativeScopes.has(scope)) break;
            relativeScopes.add(scope);
          }
        }
      }
    }
  }

  function mayName(id: Identifier | undefined): boolean {
    if (!id) return false;
    if (unresolvedResource) return true;
    if (
      unresolvedFragment &&
      (typeof id.value !== 'string' || id.value.includes('#'))
    )
      return true;
    if (!id.uri) return uris.size > 0;
    // A fragment reference can select a subschema of a named resource.
    return uris.has(id.uri) || resources.has(id.uri.replace(/#$/, ''));
  }

  // Identifiers in a parser-expanded component may enclose reference
  // keywords that are unavailable at the original use site.
  const coveredPaths = new Map<string, boolean>();
  function isExpanded(path: string): boolean {
    const unchecked: string[] = [];
    let covered = false;
    for (const scope of schemaScopes(path)) {
      const cached = coveredPaths.get(scope);
      if (paths.has(scope) || cached !== undefined) {
        covered = cached ?? true;
        break;
      }
      unchecked.push(scope);
    }
    for (const scope of unchecked) coveredPaths.set(scope, covered);
    return covered;
  }

  return { hasReferences: paths.size > 0, relativeScopes, mayName, isExpanded };
}

export function mayHaveIdentifierReferences(
  before: unknown,
  after: unknown,
  originals?: { before: unknown; after: unknown },
) {
  const pairs = [
    [referenceKeywords(before), referenceKeywords(after)] as const,
  ];
  if (originals)
    pairs.push([
      referenceKeywords(originals.before),
      referenceKeywords(originals.after),
    ]);
  if (pairs.some((pair) => pair.some(({ complete }) => !complete))) return true;
  const refs = indexReferences(
    pairs.map(([prior, current]) => [prior.references, current.references]),
  );
  if (!refs.hasReferences) return false;
  for (const [prior, current] of pairs) {
    for (const path of new Set([
      ...prior.identifiers.keys(),
      ...current.identifiers.keys(),
    ])) {
      const oldId = prior.identifiers.get(path);
      const newId = current.identifiers.get(path);
      if (
        oldId?.uri === newId?.uri &&
        (oldId?.uri || oldId?.value === newId?.value)
      )
        continue;
      if (
        refs.relativeScopes.has(path) ||
        refs.mayName(oldId) ||
        refs.mayName(newId) ||
        refs.isExpanded(path)
      )
        return true;
    }
  }
  return false;
}

function identifierUri(value: unknown, base?: string) {
  if (
    typeof value !== 'string' ||
    !value ||
    /[^a-z\d\-._~:/?#[\]@!$&'()*+,;=%]|%(?![\da-f]{2})/i.test(value)
  ) {
    return undefined;
  }
  try {
    return new URL(value, base).href;
  } catch {
    return undefined;
  }
}

export function isIdentifierMetadata(schema: Schema, key: string): boolean {
  return (
    key === '$id' &&
    identifierUri(schema.$id, 'https://example.invalid/') !== undefined
  );
}

// Resolve only references whose effective URI matches an explicitly named
// schema in the input. External retrieval and implicit locations are outside
// this proof. Keep the original graph for native diff evidence and overrides.
export function resolveIdentifierReferences(
  value: unknown,
): Schema | undefined {
  const root = record(value);
  if (!root) return undefined;
  const bases = new Map<Schema, string | undefined>();
  const resources = new Map<string, Schema>();

  function index(node: Schema, inherited?: string, depth = 0): boolean {
    if (depth >= 48 || bases.size >= maxSchemaNodes) return false;
    const ref = Object.hasOwn(node, '$ref');
    const namesResource = !ref && Object.hasOwn(node, '$id');
    const base = namesResource ? identifierUri(node.$id, inherited) : inherited;
    if (namesResource && base === undefined) return false;
    if (bases.has(node)) return bases.get(node) === base;
    bases.set(node, base);
    if (namesResource && base !== undefined) {
      if (resources.has(base)) return false;
      resources.set(base, node);
    }
    if (ref) return true;
    for (const { value } of children(node)) {
      const child = record(value);
      if (child && !index(child, base, depth + 1)) return false;
    }
    return true;
  }

  if (!index(root)) return undefined;

  const projected = new Map<Schema, Schema | undefined>();
  function project(node: Schema, depth = 0): Schema | undefined {
    if (depth >= 48) return undefined;
    if (projected.has(node)) return projected.get(node);
    projected.set(node, undefined);
    if (Object.hasOwn(node, '$ref')) {
      const uri = identifierUri(node.$ref, bases.get(node));
      const target = uri === undefined ? undefined : resources.get(uri);
      const resolved = target && project(target, depth + 1);
      projected.set(node, resolved);
      return resolved;
    }

    const result = { ...node };
    delete result.definitions;
    const copied = new Map<string, Schema | unknown[]>();
    for (const { key, member, value } of children(node)) {
      if (key === 'definitions') continue;
      const child = record(value);
      if (!child) continue;
      const next = project(child, depth + 1);
      if (!next) return undefined;
      if (member === undefined) {
        result[key] = next;
        continue;
      }
      let map = copied.get(key);
      if (!map) {
        const container = node[key];
        map = Array.isArray(container)
          ? [...container]
          : { ...record(container) };
        copied.set(key, map);
        result[key] = map;
      }
      Object.defineProperty(map, member, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: next,
      });
    }
    projected.set(node, result);
    return result;
  }

  return project(root);
}
