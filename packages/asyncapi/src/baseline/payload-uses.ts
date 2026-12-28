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

type PayloadUse = {
  operation: string;
  channelName: string;
  selectionIndexes: string[];
  message: string;
  direction?: PayloadDirection;
  schema: Document;
  schemaFormat?: string;
};

function documentUses(document: Document) {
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
    const channelNames = channels.filter(([, value]) => value === channel);
    const messages = Object.entries(record(channel.messages) ?? {}).map(
      ([key, value]) => [key, resolve(document, value)] as const,
    );
    const selection = Array.isArray(definition.messages)
      ? definition.messages.map((message) => resolve(document, message))
      : undefined;
    for (const [message, definitionMessage] of messages) {
      if (
        !definitionMessage ||
        (selection && !selection.includes(definitionMessage))
      )
        continue;
      const payload = resolve(document, definitionMessage.payload);
      if (!payload) continue;
      const schemaFormat =
        typeof payload.schemaFormat === 'string'
          ? payload.schemaFormat
          : undefined;
      const schema =
        schemaFormat === undefined
          ? payload
          : resolve(document, payload.schema);
      if (!schema) continue;
      const ambiguous =
        channelNames.length !== 1 ||
        (selection &&
          messages.filter(([, item]) => item === definitionMessage).length !==
            1);
      const direction =
        !ambiguous &&
        (definition.action === 'send' || definition.action === 'receive')
          ? definition.action
          : undefined;
      for (const [channelName] of channelNames) {
        uses.set(JSON.stringify([operation, channelName, message]), {
          operation,
          channelName,
          selectionIndexes:
            selection?.flatMap((selected, index) =>
              selected === definitionMessage ? [String(index)] : [],
            ) ?? [],
          message,
          direction,
          schema,
          schemaFormat,
        });
      }
    }
  }
  return uses;
}

function referenceScope(document: Document, use: PayloadUse) {
  const message = ['messages', use.message];
  const suffix =
    use.schemaFormat === undefined ? ['payload'] : ['payload', 'schema'];
  const origins = [
    ['channels', use.channelName, ...message, ...suffix],
    ['operations', use.operation, 'channel', ...message, ...suffix],
    ...use.selectionIndexes.map((index) => [
      'operations',
      use.operation,
      'messages',
      index,
      ...suffix,
    ]),
  ];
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

export function matchPayloadUses(
  before: Document,
  after: Document,
  references: PayloadReferenceDocuments,
) {
  const previous = documentUses(before);
  const pairs = [];
  for (const [key, current] of documentUses(after)) {
    const prior = previous.get(key);
    if (!prior) continue;
    const priorScope = referenceScope(references.before, prior);
    const currentScope = referenceScope(references.after, current);
    pairs.push({
      applies(path: string, relative: string) {
        return (
          priorScope(relative).has(path) && currentScope(relative).has(path)
        );
      },
      operation: current.operation,
      message: current.message,
      direction:
        prior.direction === current.direction &&
        prior.schemaFormat === current.schemaFormat
          ? current.direction
          : undefined,
      schemaFormat: current.schemaFormat,
      before: prior.schema,
      after: current.schema,
    });
  }
  return pairs;
}

export function indexPayloadSchemas(root: Document) {
  const indexed = new WeakMap<Document, string[]>();
  function visit(
    schema: Document,
    path: string,
    ancestors: readonly Document[],
  ) {
    if (ancestors.includes(schema)) return;
    const paths = indexed.get(schema) ?? [];
    paths.push(path);
    indexed.set(schema, paths);
    const next = [...ancestors, schema];
    const items = record(schema.items);
    if (items) visit(items, path + '/items', next);
    for (const [name, value] of Object.entries(
      record(schema.properties) ?? {},
    )) {
      const property = record(value);
      if (property) visit(property, path + '/properties' + pointer(name), next);
    }
  }
  visit(root, '', []);
  return indexed;
}

export function pathsRelativeTo(
  document: Document,
  path: string,
  root: Document,
  schemas: WeakMap<Document, string[]>,
) {
  const segments = path.slice(1).split('/');
  const component = path.startsWith('/components/schemas/');
  const collection =
    segments[0] === 'components' ? segments.slice(1) : segments;
  const [section, , role, , field, aliasedField] = collection;
  const messagePayload =
    (section === 'messages' && role === 'payload') ||
    (section === 'channels' && role === 'messages' && field === 'payload') ||
    (section === 'operations' &&
      ((role === 'messages' && field === 'payload') ||
        (role === 'channel' &&
          collection[3] === 'messages' &&
          aliasedField === 'payload')));
  if (!component && !messagePayload) return [];

  let cursor: unknown = document;
  let evidence: string[] = [];
  for (let index = 0; index <= segments.length; index++) {
    const suffix =
      index < segments.length ? '/' + segments.slice(index).join('/') : '';
    const schema = record(cursor);
    if (schema && component) {
      const occurrences = schemas.get(schema);
      const paths = occurrences?.map((relative) => relative + suffix);
      if (paths) evidence = paths;
    }
    if (cursor === root) return [suffix];
    cursor = (cursor as Document | undefined)?.[
      pointerSegment(segments[index] ?? '')
    ];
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
