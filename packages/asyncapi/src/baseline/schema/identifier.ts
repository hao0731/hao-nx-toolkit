import { effectiveSchemaFormat } from '../formats/registry';
import { pointer } from '../pointer';
import {
  localPointer,
  referenceValue,
  type PayloadReferenceDocuments,
} from '../payload-references';
import {
  identifierUri,
  isUriReference,
  mayNameResolvedReference,
  normalizeUriReference,
  relativeResource,
  type RelativeResource,
} from './identifier-uri';

type Schema = Record<string, unknown>;

const maxSchemaNodes = 8192;

function record(value: unknown): Schema | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Schema)
    : undefined;
}

function definesIdentifier(schema: Schema): boolean {
  // Empty URI references inherit the existing resource and name no fragment.
  return (
    Object.hasOwn(schema, '$id') && schema.$id !== '' && schema.$id !== '#'
  );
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

type Resource = {
  uri?: string;
  relative?: { value: string; components: RelativeResource };
  unresolved?: { value: unknown; inherited?: Resource };
};
type IdentifierName = {
  value: unknown;
  uri?: string;
  relativeFragment?: string;
};
type Identifier = {
  name?: IdentifierName;
  resource?: Resource;
};
type Reference = {
  occurrence: string;
  value: unknown;
  uri?: string;
  relative: boolean;
  targetInspected: boolean;
  resource?: Resource;
  inherited?: Resource;
};
type ScopedSchema = { schema: Schema; inherited?: Resource };
type SchemaPosition = ScopedSchema & {
  path: string;
  resource?: Resource;
  aliasDepth: number;
};

export interface OriginalSchemas {
  before: unknown;
  after: unknown;
  documents?: PayloadReferenceDocuments;
  locations?: {
    before?: readonly string[];
    after?: readonly string[];
  };
}

function schemaRootLength(document: Schema, path: readonly string[]) {
  const offset = path[0] === 'components' ? 1 : 0;
  const section = path[offset];
  let length: number;
  if (offset && section === 'schemas' && path.length >= 3) {
    length = 3;
  } else if (offset && section === 'messageTraits' && path[3] === 'headers') {
    length = 4;
  } else {
    const messageLength =
      offset && section === 'messages'
        ? 3
        : section === 'channels' && path[offset + 2] === 'messages'
          ? offset + 4
          : undefined;
    if (messageLength === undefined) return undefined;
    const field = path[messageLength];
    if (field === 'traits' && path[messageLength + 2] === 'headers') {
      length = messageLength + 3;
    } else if (field === 'headers' || field === 'payload') {
      length = messageLength + 1;
    } else {
      return undefined;
    }
  }
  const fieldSchema = record(referenceValue(document, path.slice(0, length)));
  if (typeof fieldSchema?.schemaFormat === 'string') {
    return path[length] === 'schema' &&
      effectiveSchemaFormat(fieldSchema.schemaFormat).dialect
      ? length + 1
      : undefined;
  }
  return length;
}

function nestedSchema(
  document: Schema,
  path: readonly string[],
): ScopedSchema | undefined {
  const rootLength = schemaRootLength(document, path);
  if (rootLength === undefined) return undefined;
  let schema = record(referenceValue(document, path.slice(0, rootLength)));
  let inherited: Resource | undefined;
  for (let index = rootLength; schema && index < path.length;) {
    if (Object.hasOwn(schema, '$ref')) return undefined;
    if (definesIdentifier(schema)) {
      if (typeof schema.$id !== 'string') return undefined;
      inherited = scopeIdentifier(schema.$id, inherited).resource;
    }
    const key = path[index];
    const value = referenceValue(schema, [key]);
    const collection =
      schemaMaps.includes(key) ||
      (schemaArrays.includes(key) && Array.isArray(value));
    if (collection && index + 1 < path.length) {
      schema = record(referenceValue(schema, path.slice(index, index + 2)));
      index += 2;
    } else if (
      !collection &&
      (singleSchemas.includes(key) || schemaArrays.includes(key))
    ) {
      schema = record(value);
      index += 1;
    } else {
      return undefined;
    }
  }
  if (!schema) return undefined;
  return { schema, inherited };
}

function localSchemaTarget(document: Schema | undefined, ref: unknown) {
  if (!document) return undefined;
  const seen = new Set<Schema>();
  while (typeof ref === 'string' && seen.size < maxSchemaNodes) {
    const path = localPointer(ref);
    if (!path) return undefined;
    const target = nestedSchema(document, path);
    if (!target || seen.has(target.schema)) return undefined;
    if (!Object.hasOwn(target.schema, '$ref')) return target;
    // A fragment at a nested alias may resolve against an enclosing resource.
    if (target.inherited) return target;
    seen.add(target.schema);
    ref = target.schema.$ref;
  }
  return undefined;
}

function referenceKeywords(
  value: unknown,
  document?: Schema,
  inherited?: Resource,
) {
  const identifiers = new Map<string, Identifier>();
  const references = new Map<string, Reference>();
  let remaining = maxSchemaNodes;
  const pending: (SchemaPosition | { leave: Schema })[] = [];
  const active = new WeakSet<Schema>();

  function enqueue(
    value: unknown,
    path: string,
    resource?: Resource,
    inherited?: Resource,
    aliasDepth = 0,
  ) {
    const schema = record(value);
    if (!schema || active.has(schema)) return true;
    if (--remaining < 0) return false;
    pending.push({ schema, path, resource, inherited, aliasDepth });
    return true;
  }

  enqueue(value, '', inherited, inherited);
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    if ('leave' in entry) {
      active.delete(entry.leave);
      continue;
    }
    const { schema, path, inherited, aliasDepth } = entry;
    let { resource } = entry;
    if (Object.hasOwn(schema, '$ref')) {
      const absolute = identifierUri(schema.$ref);
      const target = localSchemaTarget(document, schema.$ref);
      active.add(schema);
      pending.push({ leave: schema });
      const targetInspected = !!target && !active.has(target.schema);
      // Distinguish the scope of each hop without changing the path of the
      // expanded target in the payload.
      const hop = aliasDepth ? path + '/$ref/' + aliasDepth : path;
      if (inherited) identifiers.set(hop, { resource: inherited });
      references.set(hop, {
        occurrence: path,
        value: schema.$ref,
        uri: absolute ?? identifierUri(schema.$ref, resource?.uri),
        relative: absolute === undefined,
        targetInspected,
        resource,
        inherited,
      });
      if (
        targetInspected &&
        !enqueue(
          target.schema,
          path,
          target.inherited,
          target.inherited,
          aliasDepth + 1,
        )
      )
        return { identifiers, references, complete: false };
      continue;
    }
    active.add(schema);
    pending.push({ leave: schema });
    if (definesIdentifier(schema)) {
      const identifier = scopeIdentifier(schema.$id, resource);
      identifiers.set(path, identifier);
      resource = identifier.resource;
    } else if (inherited) {
      identifiers.set(path, { resource: inherited });
    }
    for (const { key, member, value } of children(schema)) {
      const childPath =
        path + pointer(key) + (member === undefined ? '' : pointer(member));
      if (!enqueue(value, childPath, resource))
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

function referenceFragment(value: string) {
  const separator = value.indexOf('#');
  if (separator < 0) return undefined;
  const fragment = value.slice(separator);
  try {
    // Keep malformed fragments conservative while comparing valid URI names.
    decodeURIComponent(fragment);
    return normalizeUriReference(fragment).slice(1);
  } catch {
    return undefined;
  }
}

function indexReferences(
  pairs: readonly (readonly [
    ReadonlyMap<string, Reference>,
    ReadonlyMap<string, Reference>,
  ])[],
) {
  const uninspected = new Set<string>();
  let hasReferences = false;
  const relativeScopes = new Set<string>();
  const uris = new Set<string>();
  const resources = new Set<string>();
  let unresolvedResource = false;
  const unresolvedFragments = new Set<string>();
  const fragments = new Set<string>();

  for (const [before, after] of pairs) {
    for (const [current, other] of [
      [before, after],
      [after, before],
    ] as const) {
      for (const [path, ref] of current) {
        hasReferences = true;
        if (!ref.targetInspected) uninspected.add(ref.occurrence);
        if (typeof ref.value === 'string') {
          const fragment = referenceFragment(ref.value);
          if (fragment) fragments.add(fragment);
        }
        if (ref.uri) {
          uris.add(ref.uri);
          resources.add(ref.uri.split('#', 1)[0]);
        } else if (
          typeof ref.value === 'string' &&
          ref.value.startsWith('#') &&
          ref.value.length > 1
        ) {
          const fragment = referenceFragment(ref.value);
          if (fragment === undefined) unresolvedResource = true;
          else unresolvedFragments.add(fragment);
        } else {
          unresolvedResource = true;
        }
        // An identifier edit matters to an outgoing reference only if
        // the effective scope at that occurrence can change its target.
        const peer = other.get(path);
        if (
          ref.relative &&
          (ref.uri !== peer?.uri ||
            (!ref.uri &&
              (!peer ||
                ref.value !== peer.value ||
                changesReferenceBase(ref.resource, peer.resource))))
        ) {
          if (ref.inherited) {
            relativeScopes.add(path);
            continue;
          }
          for (const scope of schemaScopes(ref.occurrence)) {
            // A target's own identifier has no bearing on how the incoming
            // reference was resolved in its containing schema.
            if (scope === ref.occurrence) continue;
            if (relativeScopes.has(scope)) break;
            relativeScopes.add(scope);
          }
        }
      }
    }
  }

  function mayName(id: IdentifierName | undefined): boolean {
    if (!id) return false;
    // When the base is unknown, a plain-name identifier can only
    // be selected by a reference carrying the same fragment.
    if (
      !id.uri &&
      typeof id.value === 'string' &&
      /^#[a-z][a-z0-9._:-]*$/i.test(id.value)
    )
      return fragments.has(id.value.slice(1));
    if (unresolvedResource) return true;
    if (unresolvedFragments.size) {
      if (typeof id.value !== 'string') return true;
      // An empty fragment identifies the resource itself. A plain name can
      // match the same fragment, while a JSON Pointer selects a location.
      const fragment = referenceFragment(id.uri ?? id.value);
      if (fragment && unresolvedFragments.has(fragment)) return true;
    }
    if (!id.uri) {
      for (const uri of uris) {
        if (mayNameResolvedReference(id.value, uri)) return true;
      }
      return false;
    }
    // A fragment reference can select a subschema of a named resource.
    return uris.has(id.uri) || resources.has(id.uri);
  }

  // Identifiers in a parser-expanded component may enclose reference
  // keywords that are unavailable at the original use site.
  const coveredPaths = new Map<string, boolean>();
  function mayHideReferences(path: string): boolean {
    const unchecked: string[] = [];
    let covered = false;
    for (const scope of schemaScopes(path)) {
      const cached = coveredPaths.get(scope);
      if (uninspected.has(scope) || cached !== undefined) {
        covered = cached ?? true;
        break;
      }
      unchecked.push(scope);
    }
    for (const scope of unchecked) coveredPaths.set(scope, covered);
    return covered;
  }

  return { hasReferences, relativeScopes, mayName, mayHideReferences };
}

// The scope analysis counts occurrences. An existence check only needs to
// visit each input object once, even when the parser shares schema objects.
function keywordPresence(
  value: unknown,
  document?: Schema,
  inherited?: Resource,
) {
  const seen = new WeakSet<Schema>();
  const pending: Schema[] = [];
  let identifier = inherited !== undefined;
  let reference = false;

  function enqueue(value: unknown) {
    const schema = record(value);
    if (!schema || seen.has(schema)) return;
    seen.add(schema);
    pending.push(schema);
  }

  enqueue(value);
  for (let schema = pending.pop(); schema; schema = pending.pop()) {
    if (Object.hasOwn(schema, '$ref')) {
      reference = true;
      const target = localSchemaTarget(document, schema.$ref);
      identifier ||= target?.inherited !== undefined;
      enqueue(target?.schema);
    } else {
      if (definesIdentifier(schema)) identifier = true;
      for (const child of children(schema)) enqueue(child.value);
    }
    if (identifier && reference) break;
  }
  return { identifier, reference };
}

// A shape-preserving edit can prove its identifier scopes unchanged even
// when there are too many schema occurrences to index by path. Only accept
// a one-to-one mapping of schema objects, so shared children cost one visit.
function identifiersUnchanged(
  before: unknown,
  after: unknown,
  documents?: PayloadReferenceDocuments,
): boolean {
  const priorPairs = new WeakMap<Schema, Schema>();
  const currentPairs = new WeakMap<Schema, Schema>();
  const pending: [unknown, unknown][] = [[before, after]];
  for (let pair = pending.pop(); pair; pair = pending.pop()) {
    const left = record(pair[0]);
    const right = record(pair[1]);
    if (!left || !right) {
      if (left !== right) return false;
      continue;
    }
    const matched = priorPairs.get(left);
    if (matched === right) continue;
    if (matched || currentPairs.has(right)) return false;
    priorPairs.set(left, right);
    currentPairs.set(right, left);

    if (Object.hasOwn(left, '$ref') || Object.hasOwn(right, '$ref')) {
      if (left.$ref !== right.$ref) return false;
      if (documents) {
        const prior = localSchemaTarget(documents.before, left.$ref);
        const current = localSchemaTarget(documents.after, right.$ref);
        if (
          !prior ||
          !current ||
          changesReferenceBase(prior.inherited, current.inherited)
        )
          return false;
        pending.push([prior.schema, current.schema]);
      }
      continue;
    }
    const leftId = definesIdentifier(left) ? left.$id : undefined;
    const rightId = definesIdentifier(right) ? right.$id : undefined;
    if (leftId !== rightId) return false;
    const schemas = (node: Schema) =>
      new Map(
        Array.from(children(node))
          .filter(({ value }) => record(value))
          .map(
            ({ key, member, value }) =>
              [
                pointer(key) + (member === undefined ? '' : pointer(member)),
                value,
              ] as const,
          ),
      );
    const prior = schemas(left);
    const current = schemas(right);
    if (prior.size !== current.size) return false;
    for (const [path, value] of prior) pending.push([value, current.get(path)]);
  }
  return true;
}

function resourcePart(value: string) {
  return value.split('#', 1)[0];
}

function scopeIdentifier(value: unknown, inherited?: Resource): Identifier {
  if (typeof value === 'string') value = normalizeUriReference(value);
  const uri = identifierUri(value, inherited?.uri);
  const part = typeof value === 'string' ? resourcePart(value) : value;
  // A fragment names a location in the inherited resource.
  let resource = inherited;
  if (part !== '') {
    if (uri) {
      resource = { uri: resourcePart(uri) };
    } else {
      resource = { unresolved: { value: part, inherited } };
      if (
        typeof part === 'string' &&
        !inherited?.uri &&
        !inherited?.unresolved
      ) {
        const components = relativeResource(
          part,
          inherited?.relative?.components,
        );
        if (components) resource = { relative: { value: part, components } };
      }
    }
  }
  const relativeFragment =
    resource?.relative && isUriReference(value)
      ? value.slice(resourcePart(value).length)
      : undefined;
  return { name: { value, uri, relativeFragment }, resource };
}

function changesReferenceBase(before?: Resource, after?: Resource) {
  while (before !== after) {
    const left = before?.relative?.components;
    const right = after?.relative?.components;
    if (
      before?.uri !== after?.uri ||
      !!left !== !!right ||
      left?.authority !== right?.authority ||
      left?.path !== right?.path ||
      left?.query !== right?.query ||
      before?.unresolved?.value !== after?.unresolved?.value ||
      !!before?.unresolved !== !!after?.unresolved
    )
      return true;
    before = before?.unresolved?.inherited;
    after = after?.unresolved?.inherited;
  }
  return false;
}

function sameIdentifierName(before?: IdentifierName, after?: IdentifierName) {
  if (!before || !after) return before === after;
  if (before.uri !== after.uri) return false;
  return (
    !!before.uri ||
    before.value === after.value ||
    (before.relativeFragment !== undefined &&
      before.relativeFragment === after.relativeFragment)
  );
}

function possibleIdentifierName(id?: Identifier): IdentifierName | undefined {
  if (id?.name) return id.name;
  const resource = id?.resource;
  return (
    resource && {
      value:
        resource.uri ?? resource.relative?.value ?? resource.unresolved?.value,
      uri: resource.uri,
    }
  );
}

export function mayHaveIdentifierReferences(
  before: unknown,
  after: unknown,
  originals?: OriginalSchemas,
) {
  const pairs = [
    [referenceKeywords(before), referenceKeywords(after)] as const,
  ];
  function enclosingScope(side: 'before' | 'after') {
    const document = originals?.documents?.[side];
    const location = originals?.locations?.[side];
    return document && location
      ? nestedSchema(document, location)?.inherited
      : undefined;
  }
  const beforeScope = enclosingScope('before');
  const afterScope = enclosingScope('after');
  if (originals)
    pairs.push([
      referenceKeywords(
        originals.before,
        originals.documents?.before,
        beforeScope,
      ),
      referenceKeywords(
        originals.after,
        originals.documents?.after,
        afterScope,
      ),
    ]);
  if (pairs.some((pair) => pair.some(({ complete }) => !complete))) {
    const keywords = [
      keywordPresence(before),
      keywordPresence(after),
      keywordPresence(
        originals?.before,
        originals?.documents?.before,
        beforeScope,
      ),
      keywordPresence(
        originals?.after,
        originals?.documents?.after,
        afterScope,
      ),
    ];
    return (
      keywords.some(({ identifier }) => identifier) &&
      keywords.some(({ reference }) => reference) &&
      (changesReferenceBase(beforeScope, afterScope) ||
        !identifiersUnchanged(before, after) ||
        (!!originals &&
          !identifiersUnchanged(
            originals.before,
            originals.after,
            originals.documents,
          )))
    );
  }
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
      const changedBase = changesReferenceBase(
        oldId?.resource,
        newId?.resource,
      );
      if (!changedBase && sameIdentifierName(oldId?.name, newId?.name))
        continue;
      if (
        (refs.relativeScopes.has(path) && changedBase) ||
        refs.mayName(
          changedBase ? possibleIdentifierName(oldId) : oldId?.name,
        ) ||
        refs.mayName(
          changedBase ? possibleIdentifierName(newId) : newId?.name,
        ) ||
        refs.mayHideReferences(path)
      )
        return true;
    }
  }
  return false;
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
    const namesResource = !ref && definesIdentifier(node);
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
