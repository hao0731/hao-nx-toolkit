import type { PayloadDirection } from './payload-analyzer';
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
  operationDefinition: Document;
  channelName: string;
  channel: Document;
  messageDefinition: Document;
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
          operationDefinition: definition,
          channelName,
          channel,
          messageDefinition: definitionMessage,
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

function appliesToUse(document: Document, path: string, use: PayloadUse) {
  const segments = path.slice(1).split('/').map(pointerSegment);
  const component = segments[0] === 'components';
  const [section, name, role, key, message] = component
    ? segments.slice(1)
    : segments;
  const definition = (collection: unknown) =>
    resolve(document, record(collection)?.[name]);
  const components = record(document.components);
  switch (section) {
    case 'schemas':
      return component;
    case 'messages':
      return (
        component && definition(components?.messages) === use.messageDefinition
      );
    case 'channels':
      return (
        (component
          ? definition(components?.channels) === use.channel
          : name === use.channelName) &&
        role === 'messages' &&
        key === use.message
      );
    case 'operations':
      return (
        (component
          ? definition(components?.operations) === use.operationDefinition
          : name === use.operation) &&
        ((role === 'channel' &&
          key === 'messages' &&
          message === use.message) ||
          (role === 'messages' && use.selectionIndexes.includes(key)))
      );
    default:
      return false;
  }
}

export function matchPayloadUses(before: Document, after: Document) {
  const previous = documentUses(before);
  const pairs = [];
  for (const [key, current] of documentUses(after)) {
    const prior = previous.get(key);
    if (!prior) continue;
    pairs.push({
      operation: current.operation,
      applies(path: string) {
        return (
          appliesToUse(before, path, prior) &&
          appliesToUse(after, path, current)
        );
      },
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
  if (!component && !messagePayload) return { evidence: [], scope: [] };

  let cursor: unknown = document;
  let evidence: string[] = [];
  let componentScope: string[] = [];
  for (let index = 0; index <= segments.length; index++) {
    const suffix =
      index < segments.length ? '/' + segments.slice(index).join('/') : '';
    const schema = record(cursor);
    if (schema && component) {
      const occurrences = schemas.get(schema);
      const paths = occurrences?.map((relative) => relative + suffix);
      // Only the named component scopes its decision. Deeper shared schema
      // objects can supply evidence for other paths without inheriting it.
      if (index === 3) componentScope = paths ?? [];
      if (paths) evidence = paths;
    }
    if (cursor === root) {
      return {
        evidence: [suffix],
        scope: component ? componentScope : [suffix],
      };
    }
    cursor = (cursor as Document | undefined)?.[
      pointerSegment(segments[index] ?? '')
    ];
  }
  return { evidence, scope: componentScope };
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
