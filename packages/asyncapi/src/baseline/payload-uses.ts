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

export function matchPayloadUses(before: Document, after: Document) {
  const previous = documentUses(before);
  const pairs = [];
  for (const [key, current] of documentUses(after)) {
    const prior = previous.get(key);
    if (!prior) continue;
    pairs.push({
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
  let relatives: string[] = [];
  for (let index = 0; index <= segments.length; index++) {
    const suffix =
      index < segments.length ? '/' + segments.slice(index).join('/') : '';
    if (cursor === root) return [suffix];
    const schema = record(cursor);
    if (schema && component) {
      const aliases = schemas.get(schema);
      if (aliases) relatives = aliases.map((relative) => relative + suffix);
    }
    cursor = (cursor as Document | undefined)?.[
      pointerSegment(segments[index] ?? '')
    ];
  }
  return relatives;
}

// The parser annotates schema objects, including branches the analyzer does not
// interpret. Match schema positions so lookalike keys in data remain evidence.
const schemaRoot =
  /^(?:\/components\/schemas\/[^/]*|\/(?:components\/)?(?:messages|channels\/[^/]*\/messages|operations\/[^/]*\/(?:messages|channel\/messages))\/[^/]*\/(?:payload|headers))/;
const schemaIdSuffix =
  /^(?:\/schema)?(?:\/(?:(?:properties|patternProperties|definitions|dependencies)\/[^/]*|(?:oneOf|anyOf|allOf)\/\d+|items(?:\/\d+)?|additionalProperties|additionalItems|propertyNames|contains|not|if|then|else))*\/x-parser-schema-id$/;

export function isSchemaIdPath(path: string) {
  const root = schemaRoot.exec(path);
  return root !== null && schemaIdSuffix.test(path.slice(root[0].length));
}
