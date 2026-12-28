import type { PayloadDirection } from './payload-analyzer';
import {
  referencePaths,
  type PayloadReferenceDocuments,
} from './payload-references';
import { pointer, pointerSegment } from './pointer';

type Document = Record<string, unknown>;

function record(value: unknown): Document | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Document)
    : undefined;
}

function resolve(document: Document, value: unknown): Document | undefined {
  let current = record(value);
  const seen = new Set<Document>();
  while (current && typeof current.$ref === 'string') {
    if (!current.$ref.startsWith('#/') || seen.has(current)) return undefined;
    seen.add(current);
    current = current.$ref
      .slice(2)
      .split('/')
      .reduce<Document | undefined>(
        (parent, segment) => record(parent?.[pointerSegment(segment)]),
        document,
      );
  }
  return current;
}

function resolveSchema(document: Document, value: unknown): unknown {
  return record(value) ? resolve(document, value) : value;
}

type PayloadUse = {
  operation: string;
  channelName: string;
  selectionIndexes: string[];
  message: string;
  direction?: PayloadDirection;
  schema: unknown;
  payload: unknown;
  schemaFormat?: string;
};

function documentUses(document: Document, references: Document) {
  const channels = Object.entries(record(document.channels) ?? {}).map(
    ([key, value]) => [key, resolve(document, value)] as const,
  );
  const uses = new Map<string, PayloadUse>();
  for (const [operation, candidate] of Object.entries(
    record(document.operations) ?? {},
  )) {
    const definition = resolve(document, candidate);
    if (!definition) continue;
    const channel = resolve(document, definition.channel);
    if (!channel) continue;
    const channelNames = channels
      .filter(([, value]) => value === channel)
      .map(([name]) => name);
    const messages = Object.entries(record(channel.messages) ?? {}).map(
      ([key, value]) => [key, resolve(document, value)] as const,
    );
    const operationPath = ['operations', operation];
    const channelPaths = referencePaths(
      references,
      [...operationPath, 'channel'],
      '',
    );
    // Prefer the first matching path in the chain so an explicit alias
    // remains selected even if later references reach the same object.
    const channelNamesByPath = new Map(
      channelNames.map((name) => ['/channels' + pointer(name), name]),
    );
    const sourceChannel = channelPaths
      .map((path) => channelNamesByPath.get(path))
      .find((name) => name !== undefined);
    const selectedChannels =
      sourceChannel === undefined ? channelNames : [sourceChannel];
    const messageNamesByPath = new Map(
      channelPaths.flatMap((path) =>
        messages.map(([name]) => [path + '/messages' + pointer(name), name]),
      ),
    );
    const selection = Array.isArray(definition.messages)
      ? definition.messages.map((message, index) => {
          const resolved = resolve(document, message);
          const candidates = messages
            .filter(([, value]) => value === resolved)
            .map(([name]) => name);
          const source = referencePaths(
            references,
            [...operationPath, 'messages', String(index)],
            '',
          )
            .map((path) => messageNamesByPath.get(path))
            .find((name) => name !== undefined && candidates.includes(name));
          return {
            index: String(index),
            names: source === undefined ? candidates : [source],
          };
        })
      : undefined;
    for (const [message, definitionMessage] of messages) {
      const selected = selection?.filter(({ names }) =>
        names.includes(message),
      );
      if (!definitionMessage || selected?.length === 0) continue;
      const payload = resolveSchema(document, definitionMessage.payload);
      const wrapper = record(payload);
      const schemaFormat =
        typeof wrapper?.schemaFormat === 'string'
          ? wrapper.schemaFormat
          : undefined;
      const schema =
        schemaFormat === undefined
          ? payload
          : resolveSchema(document, wrapper?.schema);
      if (schema === undefined) continue;
      const ambiguous =
        selectedChannels.length !== 1 ||
        selected?.some(({ names }) => names.length > 1);
      const direction =
        !ambiguous &&
        (definition.action === 'send' || definition.action === 'receive')
          ? definition.action
          : undefined;
      for (const channelName of selectedChannels) {
        uses.set(JSON.stringify([operation, channelName, message]), {
          operation,
          channelName,
          selectionIndexes: selected?.map(({ index }) => index) ?? [],
          message,
          direction,
          schema,
          payload,
          schemaFormat,
        });
      }
    }
  }
  return uses;
}

function messageOrigins(use: PayloadUse) {
  const message = ['messages', use.message];
  return [
    ['channels', use.channelName, ...message],
    ['operations', use.operation, 'channel', ...message],
    ...use.selectionIndexes.map((index) => [
      'operations',
      use.operation,
      'messages',
      index,
    ]),
  ];
}

function referenceScope(document: Document, use: PayloadUse) {
  const suffix =
    use.schemaFormat === undefined ? ['payload'] : ['payload', 'schema'];
  const origins = messageOrigins(use).map((origin) => [...origin, ...suffix]);
  const cache = new Map<string, Set<string>>();
  return (relative: string) => {
    let paths = cache.get(relative);
    if (!paths) {
      paths = new Set(
        origins.flatMap((origin) => referencePaths(document, origin, relative)),
      );
      cache.set(relative, paths);
    }
    return paths;
  };
}

function referenceOccurrences(
  paths: readonly string[],
  scope: ReturnType<typeof referenceScope>,
) {
  let byOrigin: Map<string, string[]> | undefined;
  return (path: string) => {
    if (!byOrigin) {
      byOrigin = new Map();
      for (const relative of paths) {
        for (const origin of scope(relative)) {
          const matches = byOrigin.get(origin) ?? [];
          matches.push(relative);
          byOrigin.set(origin, matches);
        }
      }
    }

    const relatives = new Set<string>();
    // A local pointer can target a schema outside the standard schema
    // locations. Verify the full edit path from each candidate occurrence.
    for (
      let origin = path;
      origin;
      origin = origin.slice(0, origin.lastIndexOf('/'))
    ) {
      for (const parent of byOrigin.get(origin) ?? []) {
        const relative = parent + path.slice(origin.length);
        if (scope(relative).has(path)) relatives.add(relative);
      }
    }
    return relatives;
  };
}

export function matchPayloadUses(
  before: Document,
  after: Document,
  references: PayloadReferenceDocuments,
) {
  const previous = documentUses(before, references.before);
  const pairs = [];
  for (const [key, current] of documentUses(after, references.after)) {
    const prior = previous.get(key);
    if (!prior) continue;
    const priorScope = referenceScope(references.before, prior);
    const currentScope = referenceScope(references.after, current);
    const priorSchemas = indexPayloadSchemas(prior.schema);
    const currentSchemas = indexPayloadSchemas(current.schema);
    const referencePathsAt = referenceOccurrences(
      priorSchemas.paths,
      priorScope,
    );
    const formatChanged = prior.schemaFormat !== current.schemaFormat;
    const wrapperChanged =
      (prior.schemaFormat === undefined) !==
      (current.schemaFormat === undefined);
    const payloadRoots = new Set(
      formatChanged
        ? (
            [
              [references.before, prior],
              [references.after, current],
            ] as const
          ).flatMap(([document, use]) =>
            messageOrigins(use).flatMap((origin) =>
              referencePaths(document, origin, '').map(
                (message) => message + '/payload',
              ),
            ),
          )
        : [],
    );
    pairs.push({
      representationPath(path: string) {
        for (const root of payloadRoots) {
          if (path !== root && !path.startsWith(root + '/')) continue;
          const relative = path.slice(root.length);
          if (wrapperChanged || relative === '/schemaFormat') return relative;
        }
        return undefined;
      },
      beforePayload: prior.payload,
      afterPayload: current.payload,
      occurrences(path: string) {
        const priorEvidence = pathsRelativeTo(
          before,
          path,
          priorSchemas.bySchema,
        );
        const currentEvidence = pathsRelativeTo(
          after,
          path,
          currentSchemas.bySchema,
        );
        const relativePaths = new Map(
          priorEvidence
            .filter((relative) => currentEvidence.includes(relative))
            .map((relative) => [
              relative,
              priorScope(relative).has(path) &&
                currentScope(relative).has(path),
            ]),
        );
        for (const relative of referencePathsAt(path)) {
          if (currentScope(relative).has(path))
            relativePaths.set(relative, true);
        }
        return relativePaths;
      },
      payloadPath:
        '/channels' +
        pointer(current.channelName) +
        '/messages' +
        pointer(current.message) +
        '/payload' +
        (current.schemaFormat === undefined ? '' : '/schema'),
      operation: current.operation,
      message: current.message,
      direction:
        prior.direction === current.direction ? current.direction : undefined,
      beforeSchemaFormat: prior.schemaFormat,
      schemaFormat: current.schemaFormat,
      before: prior.schema,
      after: current.schema,
    });
  }
  return pairs;
}

const compositionKeywords = new Set(['allOf', 'anyOf', 'oneOf']);

function schemaChild(schema: Document, keyword: string, name?: string) {
  if (keyword === 'items' || keyword === 'additionalProperties') {
    return { value: record(schema[keyword]), depth: 1 };
  }
  if (name !== undefined && keyword === 'properties') {
    return { value: record(record(schema.properties)?.[name]), depth: 2 };
  }
  if (name !== undefined && compositionKeywords.has(keyword)) {
    const branches = schema[keyword];
    if (Array.isArray(branches) && Object.hasOwn(branches, name)) {
      return { value: record(branches[Number(name)]), depth: 2 };
    }
  }
  return undefined;
}

function indexPayloadSchemas(root: unknown) {
  const bySchema = new WeakMap<Document, string[]>();
  const paths: string[] = [];
  function visit(
    schema: Document,
    path: string,
    ancestors: readonly Document[],
  ) {
    if (ancestors.includes(schema)) return;
    paths.push(path);
    const occurrences = bySchema.get(schema) ?? [];
    occurrences.push(path);
    bySchema.set(schema, occurrences);
    const next = [...ancestors, schema];
    for (const key of ['items', 'additionalProperties']) {
      const child = record(schema[key]);
      if (child) visit(child, path + pointer(key), next);
    }
    for (const key of compositionKeywords) {
      const branches = schema[key];
      if (!Array.isArray(branches)) continue;
      branches.forEach((branch, index) => {
        const child = record(branch);
        if (child)
          visit(child, path + pointer(key) + pointer(String(index)), next);
      });
    }
    for (const [name, value] of Object.entries(
      record(schema.properties) ?? {},
    )) {
      const property = record(value);
      if (property) visit(property, path + '/properties' + pointer(name), next);
    }
  }
  const schema = record(root);
  if (schema) visit(schema, '', []);
  else paths.push('');
  return { bySchema, paths };
}

function pathsRelativeTo(
  document: Document,
  path: string,
  schemas: WeakMap<Document, string[]>,
) {
  const segments = path.slice(1).split('/');
  const component = segments[0] === 'components';
  const collection = component ? segments.slice(1) : segments;
  const [section, , role, , field, aliasedField] = collection;
  let schemaDepth: number;
  if (component && section === 'schemas') schemaDepth = 2;
  else if (component && section === 'messages' && role === 'payload') {
    schemaDepth = 3;
  } else if (
    (section === 'channels' || section === 'operations') &&
    role === 'messages' &&
    field === 'payload'
  ) {
    schemaDepth = 5;
  } else if (
    section === 'operations' &&
    role === 'channel' &&
    collection[3] === 'messages' &&
    aliasedField === 'payload'
  ) {
    schemaDepth = 6;
  } else return [];

  let index = schemaDepth + (component ? 1 : 0);
  let cursor = record(
    segments
      .slice(0, index)
      .reduce<unknown>(
        (value, segment) =>
          (value as Document | undefined)?.[pointerSegment(segment)],
        document,
      ),
  );
  if (
    typeof cursor?.schemaFormat === 'string' &&
    segments[index] === 'schema'
  ) {
    cursor = record(cursor.schema);
    index++;
  }

  let evidence: string[] = [];
  // Follow schema positions only. An identical object in an example or
  // another annotation is still data at that path.
  while (cursor) {
    const occurrences = schemas.get(cursor);
    if (occurrences) {
      const suffix =
        index < segments.length ? '/' + segments.slice(index).join('/') : '';
      evidence = occurrences.map((relative) => relative + suffix);
    }

    const child = schemaChild(
      cursor,
      segments[index],
      segments[index + 1] === undefined
        ? undefined
        : pointerSegment(segments[index + 1]),
    );
    if (!child) break;
    cursor = child.value;
    index += child.depth;
  }
  return evidence;
}

// Start at the schema roots visited by the parser's anonymous naming pass.
// Dereferenced replies, traits and bindings can expose the same schema objects
// at other paths. Index the objects so those paths need no special cases.
export function indexDocumentSchemas(document: Document) {
  const schemas = new WeakSet<Document>();
  const values = (map: unknown) => Object.values(record(map) ?? {});

  function visit(value: unknown) {
    const schema = record(value);
    if (!schema || schemas.has(schema)) return;
    schemas.add(schema);
    if (typeof schema.schemaFormat === 'string') visit(schema.schema);
    for (const key of [
      'properties',
      'patternProperties',
      'definitions',
      'dependencies',
    ]) {
      values(schema[key]).forEach(visit);
    }
    for (const key of ['oneOf', 'anyOf', 'allOf', 'items']) {
      const children = schema[key];
      if (Array.isArray(children)) children.forEach(visit);
      else if (key === 'items') visit(children);
    }
    for (const key of [
      'additionalProperties',
      'additionalItems',
      'propertyNames',
      'contains',
      'not',
      'if',
      'then',
      'else',
    ]) {
      visit(schema[key]);
    }
  }

  function visitMessage(value: unknown) {
    const message = record(value);
    visit(message?.headers);
    visit(message?.payload);
  }

  function visitParameter(value: unknown) {
    visit(record(value)?.schema);
  }

  for (const value of values(document.channels)) {
    const channel = record(value);
    values(channel?.messages).forEach(visitMessage);
    values(channel?.parameters).forEach(visitParameter);
  }
  const components = record(document.components);
  values(components?.messages).forEach(visitMessage);
  values(components?.schemas).forEach(visit);
  values(components?.parameters).forEach(visitParameter);
  for (const trait of values(components?.messageTraits)) {
    visit(record(trait)?.headers);
  }
  return schemas;
}

export function isSchemaIdPath(
  path: string,
  document: Document,
  schemas: WeakSet<Document>,
) {
  const segments = path.slice(1).split('/');
  if (segments.pop() !== 'x-parser-schema-id') return false;
  const parent = record(
    segments.reduce<unknown>(
      (value, key) => (value as Document | undefined)?.[pointerSegment(key)],
      document,
    ),
  );
  return parent !== undefined && schemas.has(parent);
}
