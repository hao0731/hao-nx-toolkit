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

function referenceKeywords(value: unknown) {
  const identifiers = new Map<string, unknown>();
  let reference = false;
  let remaining = maxSchemaNodes;
  const pending: { schema: Schema; path: string }[] = [];
  const seen = new WeakSet<Schema>();

  function enqueue(value: unknown, path: string) {
    const schema = record(value);
    if (!schema || seen.has(schema)) return true;
    if (--remaining < 0) return false;
    seen.add(schema);
    pending.push({ schema, path });
    return true;
  }

  enqueue(value, '');
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const { schema, path } = entry;
    if (Object.hasOwn(schema, '$ref')) {
      reference = true;
      continue;
    }
    if (Object.hasOwn(schema, '$id')) identifiers.set(path, schema.$id);
    for (const { key, member, value } of children(schema)) {
      const childPath =
        path + pointer(key) + (member === undefined ? '' : pointer(member));
      if (!enqueue(value, childPath))
        return { identifiers, reference, complete: false };
    }
  }
  return { identifiers, reference, complete: true };
}

export function mayHaveIdentifierReferences(
  before: unknown,
  after: unknown,
  originals?: { before: unknown; after: unknown },
) {
  const pairs = [[referenceKeywords(before), referenceKeywords(after)]];
  if (originals)
    pairs.push([
      referenceKeywords(originals.before),
      referenceKeywords(originals.after),
    ]);
  // The expanded graph can contain identifiers from referenced components.
  // The source graph retains reference keywords that expansion removed.
  const hasReference = pairs.some((pair) =>
    pair.some(({ reference, complete }) => reference || !complete),
  );
  return (
    hasReference &&
    pairs.some(
      ([prior, current]) =>
        ((!prior.complete || !current.complete) &&
          prior.identifiers.size + current.identifiers.size > 0) ||
        prior.identifiers.size !== current.identifiers.size ||
        [...prior.identifiers].some(
          ([path, id]) =>
            !current.identifiers.has(path) ||
            current.identifiers.get(path) !== id,
        ),
    )
  );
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
