import type { PayloadDirection } from './payload-analyzer';
import {
  isComponentMembershipChange,
  referencePaths,
  referenceValue,
  type PayloadReferenceDocuments,
} from './payload-references';
import { pointer, pointerSegment } from './pointer';

import {
  operationUses,
  record,
  replyUses,
  resolveSchema,
} from './messages/uses';

import { matchMessageIdentities } from './messages/identity';

type Document = Record<string, unknown>;

type SchemaField = 'payload' | 'headers';

type PayloadUse = {
  field: SchemaField;
  operation: string;
  reply: boolean;
  channelName: string;
  selectionIndexes: string[];
  message: string;
  identity?: string;
  direction?: PayloadDirection;
  schema: unknown;
  payload: unknown;
  schemaFormat?: string;
};

function documentUses(
  document: Document,
  references: Document,
  field: SchemaField,
) {
  const uses = new Map<string, Map<string, PayloadUse>>();
  const exchanges = [
    [false, operationUses(document, references)],
    [true, replyUses(document, references)],
  ] as const;
  for (const [reply, operations] of exchanges) {
    for (const [
      operation,
      { direction, selectedChannels, messages, messageIdentities, selection },
    ] of operations) {
      const exchangeUses = new Map<string, PayloadUse>();
      uses.set(JSON.stringify([operation, reply]), exchangeUses);
      for (const [message, definitionMessage] of messages) {
        const selected = selection?.filter(({ names }) =>
          names.includes(message),
        );
        if (!definitionMessage || selected?.length === 0) continue;
        const payload = resolveSchema(document, definitionMessage[field]);
        const wrapper = record(payload);
        const schemaFormat =
          field === 'payload' && typeof wrapper?.schemaFormat === 'string'
            ? wrapper.schemaFormat
            : undefined;
        const schema =
          schemaFormat === undefined
            ? payload
            : resolveSchema(document, wrapper?.schema);
        if (schema === undefined && field === 'payload') continue;
        const ambiguous =
          selectedChannels.length !== 1 ||
          selected?.some(({ names }) => names.length > 1);
        for (const channelName of selectedChannels) {
          exchangeUses.set(JSON.stringify([channelName, message]), {
            field,
            operation,
            reply,
            channelName,
            selectionIndexes: selected?.map(({ index }) => index) ?? [],
            message,
            identity: messageIdentities.get(message),
            direction: ambiguous ? undefined : direction,
            schema,
            payload,
            schemaFormat,
          });
        }
      }
    }
  }
  return uses;
}

function messageOrigins(use: PayloadUse) {
  const message = ['messages', use.message];
  const operation = [
    'operations',
    use.operation,
    ...(use.reply ? ['reply'] : []),
  ];
  return [
    ['channels', use.channelName, ...message],
    [...operation, 'channel', ...message],
    ...use.selectionIndexes.map((index) => [...operation, 'messages', index]),
  ];
}

function schemaOrigins(use: PayloadUse) {
  const suffix =
    use.schemaFormat === undefined ? [use.field] : [use.field, 'schema'];
  return messageOrigins(use).map((origin) => [...origin, ...suffix]);
}

function originalSchema(document: Document, use: PayloadUse) {
  for (const origin of schemaOrigins(use)) {
    // Follow message aliases and the schema's entry reference. The original
    // target still contains any references inside the schema.
    const path = referencePaths(document, origin, '').at(-1);
    if (path === undefined) continue;
    const location = path.slice(1).split('/').map(pointerSegment);
    const value = referenceValue(document, location);
    if (value !== undefined) return { value, location };
  }
  return undefined;
}

function referenceScope(document: Document, use: PayloadUse) {
  const origins = schemaOrigins(use);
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

function* pairedPayloadUses(
  previous: ReturnType<typeof documentUses>,
  latest: ReturnType<typeof documentUses>,
) {
  const identities = (uses: Map<string, PayloadUse>) =>
    new Map(
      [...uses].map(([key, use]) => [
        key,
        use.direction ? use.identity : undefined,
      ]),
    );
  for (const [exchange, current] of latest) {
    const old = previous.get(exchange);
    if (!old) continue;
    const matches = matchMessageIdentities(
      identities(old),
      identities(current),
    );
    for (const [key, use] of current) {
      const oldKey = matches.get(key);
      const prior = oldKey === undefined ? undefined : old.get(oldKey);
      if (prior) yield [prior, use] as const;
    }
  }
}

export function matchPayloadUses(
  before: Document,
  after: Document,
  references: PayloadReferenceDocuments,
  field: SchemaField = 'payload',
) {
  const previous = documentUses(before, references.before, field);
  const latest = documentUses(after, references.after, field);
  const pairs = [];
  for (const [prior, current] of pairedPayloadUses(previous, latest)) {
    const priorScope = referenceScope(references.before, prior);
    const currentScope = referenceScope(references.after, current);
    const priorSchemas = indexPayloadSchemas(prior.schema);
    const currentSchemas = indexPayloadSchemas(current.schema);
    const referencePathsAt = referenceOccurrences(
      priorSchemas.paths,
      priorScope,
    );
    const currentReferencePathsAt = referenceOccurrences(
      currentSchemas.paths,
      currentScope,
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
      originalSchemas() {
        const before = originalSchema(references.before, prior);
        const after = originalSchema(references.after, current);
        return {
          before: before?.value,
          after: after?.value,
          documents: references,
          locations: { before: before?.location, after: after?.location },
        };
      },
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
      occurrences(path: string, action: 'add' | 'remove' | 'edit') {
        const priorEvidence = pathsRelativeTo(
          before,
          path,
          priorSchemas.bySchema,
          field,
        );
        const currentEvidence = pathsRelativeTo(
          after,
          path,
          currentSchemas.bySchema,
          field,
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
        if (isComponentMembershipChange(references, 'schemas', path, action)) {
          const changedSide =
            action === 'add' ? currentReferencePathsAt : referencePathsAt;
          for (const relative of changedSide(path)) {
            relativePaths.set(relative, true);
          }
        }
        return relativePaths;
      },
      reply: current.reply,
      payloadPath:
        (current.reply
          ? '/operations' + pointer(current.operation) + '/reply/channel'
          : '/channels' + pointer(current.channelName)) +
        '/messages' +
        pointer(current.message) +
        pointer(field) +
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
  schemaField: SchemaField,
) {
  const segments = path.slice(1).split('/');
  const component = segments[0] === 'components';
  const collection = component ? segments.slice(1) : segments;
  const reply = collection[0] === 'operations' && collection[2] === 'reply';
  const exchange = reply
    ? [...collection.slice(0, 2), ...collection.slice(3)]
    : collection;
  const [section, , role, , field, aliasedField] = exchange;
  let schemaDepth: number;
  if (component && section === 'schemas') schemaDepth = 2;
  else if (component && section === 'messages' && role === schemaField) {
    schemaDepth = 3;
  } else if (
    (section === 'channels' ||
      section === 'operations' ||
      (component && section === 'replies')) &&
    role === 'messages' &&
    field === schemaField
  ) {
    schemaDepth = 5;
  } else if (
    (section === 'operations' || (component && section === 'replies')) &&
    role === 'channel' &&
    exchange[3] === 'messages' &&
    aliasedField === schemaField
  ) {
    schemaDepth = 6;
  } else return [];

  let index = schemaDepth + Number(component) + Number(reply);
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
