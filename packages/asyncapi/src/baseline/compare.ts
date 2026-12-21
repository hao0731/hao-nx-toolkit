import { isDeepStrictEqual } from 'node:util';
import { parseYamlConfig } from '../config/yaml';

type Mapping = Record<string, unknown>;
export type Severity = 'breaking' | 'review-required' | 'error';
export interface Finding {
  ruleId: string;
  severity: Severity;
  location: string;
  message: string;
}

function mapping(value: unknown): Mapping {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Mapping)
    : {};
}
function omit(value: Mapping, keys: readonly string[]): Mapping {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !keys.includes(key)),
  );
}
function strings(value: unknown): string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value
    : [];
}
function pointer(base: string, segment: string): string {
  return base + '/' + segment.replaceAll('~', '~0').replaceAll('/', '~1');
}
const descriptive = [
  'title',
  'description',
  'summary',
  'examples',
  'example',
  'externalDocs',
];

function referenceTokens(reference: string) {
  return decodeURIComponent(reference.slice(2))
    .split('/')
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
}

class Document {
  readonly value: Mapping;
  constructor(source: string, label: string) {
    this.value = parseYamlConfig(source, label);
  }

  resolve(value: unknown): unknown {
    return this.expand(value, new Set());
  }

  operation(name: string): Mapping {
    let operation = mapping(mapping(this.value.operations)[name]);
    const visited = new Set<object>();
    while (
      typeof operation.$ref === 'string' &&
      Object.keys(operation).length === 1
    ) {
      if (visited.has(operation)) return {};
      visited.add(operation);
      operation = mapping(this.reference(operation.$ref));
    }
    return operation;
  }

  private reference(reference: string): unknown {
    if (!reference.startsWith('#/'))
      throw new Error(`Unsupported AsyncAPI pointer "${reference}".`);
    const tokens = referenceTokens(reference);
    let target: unknown = this.value;
    for (const token of tokens) {
      if (
        !target ||
        typeof target !== 'object' ||
        !Object.hasOwn(target, token)
      ) {
        throw new Error(`Unresolved AsyncAPI pointer "${reference}".`);
      }
      target = (target as Mapping)[token];
    }
    return target;
  }

  private expand(value: unknown, ancestors: Set<object>): unknown {
    if (!value || typeof value !== 'object') return value;
    if (ancestors.has(value)) return { $recursive: true };
    const chain = new Set(ancestors).add(value);
    if (Array.isArray(value))
      return value.map((item) => this.expand(item, chain));
    const node = mapping(value);
    if (typeof node.$ref === 'string') {
      const target = this.reference(node.$ref);
      if (Object.keys(node).length === 1) return this.expand(target, chain);
      return {
        $reference: this.expand(target, chain),
        ...this.expandFields(omit(node, ['$ref']), chain),
      };
    }
    return this.expandFields(node, chain);
  }

  private expandFields(node: Mapping, chain: Set<object>): Mapping {
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [
        key,
        this.expand(value, chain),
      ]),
    );
  }
}

type Direction = 'send' | 'receive';
const schemaKeys = [
  'type',
  'enum',
  'required',
  'properties',
  'items',
  ...descriptive,
];

function has(values: readonly unknown[], value: unknown) {
  return values.some((item) => isDeepStrictEqual(item, value));
}

class Comparison {
  readonly findings: Finding[] = [];
  private add(
    severity: Severity,
    ruleId: string,
    location: string,
    message: string,
  ) {
    if (
      !this.findings.some(
        (item) => item.ruleId === ruleId && item.location === location,
      )
    ) {
      this.findings.push({ severity, ruleId, location, message });
    }
  }
  breaking(ruleId: string, location: string, message: string) {
    this.add('breaking', ruleId, location, message);
  }
  review(ruleId: string, location: string, message: string) {
    this.add('review-required', ruleId, location, message);
  }
  residual(
    before: Mapping,
    after: Mapping,
    path: string,
    handled: readonly string[],
  ) {
    for (const key of new Set([
      ...Object.keys(before),
      ...Object.keys(after),
    ])) {
      if (
        !handled.includes(key) &&
        !isDeepStrictEqual(before[key], after[key])
      ) {
        this.review(
          'unsupported-change',
          pointer(path, key),
          'This changed keyword or field requires manual compatibility review.',
        );
      }
    }
  }
  schema(before: unknown, after: unknown, path: string, direction: Direction) {
    if (isDeepStrictEqual(before, after)) return;
    if (
      before === null ||
      after === null ||
      typeof before !== 'object' ||
      typeof after !== 'object' ||
      Array.isArray(before) ||
      Array.isArray(after)
    ) {
      this.review(
        'unsupported-schema',
        path,
        'The payload schema changed outside the supported JSON Schema subset.',
      );
      return;
    }
    const a = mapping(before);
    const b = mapping(after);
    if (!isDeepStrictEqual(a.type, b.type)) {
      if (typeof a.type === 'string' && typeof b.type === 'string')
        this.breaking(
          'payload-type-changed',
          pointer(path, 'type'),
          'The existing JSON type changed.',
        );
      else
        this.review(
          'unsupported-type',
          pointer(path, 'type'),
          'A type constraint was introduced, removed, or is not a single JSON type.',
        );
    }
    const oldEnum = Array.isArray(a.enum) ? a.enum : undefined;
    const newEnum = Array.isArray(b.enum) ? b.enum : undefined;
    if (
      (direction === 'send' &&
        oldEnum &&
        (!newEnum || newEnum.some((value) => !has(oldEnum, value)))) ||
      (direction === 'receive' &&
        newEnum &&
        (!oldEnum || oldEnum.some((value) => !has(newEnum, value))))
    ) {
      this.breaking(
        'payload-enum-incompatible',
        pointer(path, 'enum'),
        'Allowed enum values changed incompatibly for this operation direction.',
      );
    }
    const oldRequired = strings(a.required);
    const newRequired = strings(b.required);
    for (const name of direction === 'send' ? oldRequired : newRequired) {
      if (!(direction === 'send' ? newRequired : oldRequired).includes(name)) {
        this.breaking(
          'payload-required-incompatible',
          pointer(pointer(path, 'properties'), name),
          direction === 'send'
            ? 'The producer no longer guarantees this field.'
            : 'The receiver now requires this field.',
        );
      }
    }
    const oldProperties = mapping(a.properties);
    const newProperties = mapping(b.properties);
    for (const name of new Set([
      ...Object.keys(oldProperties),
      ...Object.keys(newProperties),
    ])) {
      const location = pointer(pointer(path, 'properties'), name);
      if (
        Object.hasOwn(oldProperties, name) &&
        Object.hasOwn(newProperties, name)
      ) {
        this.schema(
          oldProperties[name],
          newProperties[name],
          location,
          direction,
        );
      } else if (Object.hasOwn(oldProperties, name)) {
        if (direction === 'send' && oldRequired.includes(name)) {
          this.breaking(
            'payload-required-incompatible',
            location,
            'The producer removed an existing required field.',
          );
        } else {
          this.review(
            'property-removed',
            location,
            'Review consumers of this removed field.',
          );
        }
      } else if (
        (a.additionalProperties !== undefined &&
          a.additionalProperties !== true) ||
        (b.additionalProperties !== undefined &&
          b.additionalProperties !== true) ||
        (direction === 'send' && newRequired.includes(name))
      ) {
        this.review(
          'property-added',
          location,
          'Review the new field in a closed object or a producer that always emits it.',
        );
      }
    }
    if (a.items !== undefined || b.items !== undefined)
      this.schema(a.items, b.items, pointer(path, 'items'), direction);
    this.residual(a, b, path, schemaKeys);
  }
}

function identities(
  entries: Mapping,
  identify: (key: string, value: Mapping) => string,
) {
  const values = new Map<string, Mapping[]>();
  for (const [key, raw] of Object.entries(entries)) {
    const value = mapping(raw);
    const identity = identify(key, value);
    values.set(identity, [...(values.get(identity) ?? []), value]);
  }
  return values;
}

const address = (key: string, value: Mapping) =>
  typeof value.address === 'string' ? value.address : '@channel:' + key;
const messageName = (key: string, value: Mapping) =>
  typeof value.name === 'string' ? value.name : key;

function mapValues(value: unknown, transform: (entry: unknown) => unknown) {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, transform(entry)]),
  );
}

function schemaWithoutDocumentation(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(schemaWithoutDocumentation);
  if (value === null || typeof value !== 'object') return value;
  if (Object.hasOwn(value, 'schemaFormat')) return value;

  // Only visit schema positions. A property name or an object value inside
  // enum, default, or a specification extension is data.
  const schema = omit(mapping(value), descriptive);
  for (const key of [
    'properties',
    'patternProperties',
    'definitions',
    '$defs',
    'dependentSchemas',
    'dependencies',
  ]) {
    if (Object.hasOwn(schema, key))
      schema[key] = mapValues(schema[key], schemaWithoutDocumentation);
  }
  for (const key of [
    'items',
    'prefixItems',
    'additionalItems',
    'additionalProperties',
    'unevaluatedItems',
    'unevaluatedProperties',
    'propertyNames',
    'contains',
    'allOf',
    'anyOf',
    'oneOf',
    'not',
    'if',
    'then',
    'else',
    '$reference',
  ]) {
    if (Object.hasOwn(schema, key))
      schema[key] = schemaWithoutDocumentation(schema[key]);
  }
  return schema;
}

function withoutDocumentation(value: unknown): Mapping {
  return omit(mapping(value), descriptive);
}

function serverWithoutDocumentation(value: unknown): Mapping {
  const server = withoutDocumentation(value);
  if (Object.hasOwn(server, 'variables'))
    server.variables = mapValues(server.variables, withoutDocumentation);
  return server;
}

function messageWithoutDocumentation(value: unknown): Mapping {
  const message = omit(mapping(value), descriptive);
  if (
    Object.hasOwn(message, 'payload') &&
    !Object.hasOwn(message, 'schemaFormat')
  )
    message.payload = schemaWithoutDocumentation(message.payload);
  if (Object.hasOwn(message, 'headers'))
    message.headers = schemaWithoutDocumentation(message.headers);
  return message;
}

function channelWithoutDocumentation(value: unknown): Mapping {
  const channel = withoutDocumentation(value);
  if (Object.hasOwn(channel, 'parameters'))
    channel.parameters = mapValues(channel.parameters, withoutDocumentation);
  if (Object.hasOwn(channel, 'messages'))
    channel.messages = mapValues(channel.messages, messageWithoutDocumentation);
  if (Array.isArray(channel.servers))
    channel.servers = channel.servers.map(serverWithoutDocumentation);
  return channel;
}

function remainingDocument(document: Document): Mapping {
  const rest = mapping(
    document.resolve(
      omit(document.value, ['channels', 'operations', 'components', 'info']),
    ),
  );
  if (Object.hasOwn(rest, 'servers'))
    rest.servers = mapValues(rest.servers, serverWithoutDocumentation);
  return rest;
}

function compareMessages(
  diff: Comparison,
  a: Map<string, Mapping[]>,
  b: Map<string, Mapping[]>,
  path: string,
  direction?: Direction,
  coveredMessages?: ReadonlySet<string>,
) {
  for (const [name, old] of a) {
    const location = pointer(path, name);
    const current = b.get(name);
    if (!current) {
      diff.breaking(
        'message-removed',
        location,
        'An existing message name disappeared.',
      );
      continue;
    }
    if (old.length !== 1 || current.length !== 1) {
      if (
        !isDeepStrictEqual(
          old.map(messageWithoutDocumentation),
          current.map(messageWithoutDocumentation),
        )
      )
        diff.review(
          'message-identity-ambiguous',
          location,
          'Multiple messages share the same name.',
        );
      continue;
    }
    const oldMessage = messageWithoutDocumentation(old[0]);
    const currentMessage = messageWithoutDocumentation(current[0]);
    if (direction) {
      diff.schema(
        oldMessage.payload,
        currentMessage.payload,
        pointer(location, 'payload'),
        direction,
      );
    } else if (
      !coveredMessages?.has(name) &&
      !isDeepStrictEqual(oldMessage.payload, currentMessage.payload)
    ) {
      diff.review(
        'operation-direction-unknown',
        pointer(location, 'payload'),
        'No matched operation establishes compatibility direction for this changed payload.',
      );
    }
    diff.residual(oldMessage, currentMessage, location, ['name', 'payload']);
  }
}

function operationMessages(operation: Mapping) {
  const messages = mapping(mapping(operation.channel).messages);
  if (!Array.isArray(operation.messages))
    return identities(messages, messageName);
  const selected = new Map<string, Mapping[]>();
  for (const [index, raw] of operation.messages.entries()) {
    const message = mapping(raw);
    const matching = Object.entries(messages).filter(([, candidate]) =>
      isDeepStrictEqual(candidate, raw),
    );
    const key = matching.length === 1 ? matching[0][0] : String(index);
    const name = messageName(key, message);
    selected.set(name, [...(selected.get(name) ?? []), message]);
  }
  return selected;
}

function operationChannelIdentity(
  document: Document,
  operationName: string,
  operation: Mapping,
): string | undefined {
  const channel = mapping(operation.channel);
  if (typeof channel.address === 'string') return channel.address;

  const reference = mapping(document.operation(operationName).channel).$ref;
  if (typeof reference !== 'string' || !reference.startsWith('#/')) return;
  const tokens = referenceTokens(reference);
  if (
    tokens.length === 2 &&
    tokens[0] === 'channels' &&
    Object.hasOwn(mapping(document.value.channels), tokens[1])
  ) {
    return address(tokens[1], channel);
  }
  return undefined;
}

export function compareBundles(before: string, after: string): Finding[] {
  const oldDocument = new Document(before, 'historical bundle');
  const newDocument = new Document(after, 'current bundle');
  const a = (field: string) =>
    mapping(oldDocument.resolve(oldDocument.value[field]));
  const b = (field: string) =>
    mapping(newDocument.resolve(newDocument.value[field]));
  const oldChannels = identities(a('channels'), address);
  const newChannels = identities(b('channels'), address);
  const oldOperations = a('operations');
  const newOperations = b('operations');
  const covered = new Map<string, Set<string>>();
  for (const [name, old] of Object.entries(oldOperations)) {
    if (!Object.hasOwn(newOperations, name)) continue;
    const previous = mapping(old);
    const current = mapping(newOperations[name]);
    const route = operationChannelIdentity(oldDocument, name, previous);
    if (
      route === undefined ||
      route !== operationChannelIdentity(newDocument, name, current) ||
      previous.action !== current.action ||
      (previous.action !== 'send' && previous.action !== 'receive')
    )
      continue;
    const matches = covered.get(route) ?? new Set<string>();
    const currentMessages = operationMessages(current);
    for (const message of operationMessages(previous).keys()) {
      if (currentMessages.has(message)) matches.add(message);
    }
    covered.set(route, matches);
  }
  const diff = new Comparison();
  for (const [name, old] of oldChannels) {
    const path = pointer('/channels', name);
    const current = newChannels.get(name);
    if (!current) {
      diff.breaking(
        'channel-removed',
        path,
        'An existing channel address disappeared.',
      );
      continue;
    }
    if (old.length !== 1 || current.length !== 1) {
      if (
        !isDeepStrictEqual(
          old.map(channelWithoutDocumentation),
          current.map(channelWithoutDocumentation),
        )
      )
        diff.review(
          'channel-identity-ambiguous',
          path,
          'Multiple channels share this address.',
        );
      continue;
    }
    compareMessages(
      diff,
      identities(mapping(old[0].messages), messageName),
      identities(mapping(current[0].messages), messageName),
      pointer(path, 'messages'),
      undefined,
      covered.get(name),
    );
    diff.residual(
      channelWithoutDocumentation(old[0]),
      channelWithoutDocumentation(current[0]),
      path,
      ['address', 'messages'],
    );
  }
  for (const [name, old] of Object.entries(oldOperations)) {
    const path = pointer('/operations', name);
    const previous = mapping(old);
    if (!Object.hasOwn(newOperations, name)) {
      const renamed = Object.entries(newOperations).some(
        ([key, value]) =>
          !Object.hasOwn(oldOperations, key) &&
          mapping(mapping(value).channel).address ===
            mapping(previous.channel).address,
      );
      if (renamed)
        diff.review(
          'operation-rename',
          path,
          'A new operation shares this address. Review the operation mapping.',
        );
      else
        diff.breaking(
          'operation-removed',
          path,
          'An existing operation disappeared.',
        );
      continue;
    }
    const current = mapping(newOperations[name]);
    const previousChannel = mapping(previous.channel);
    const currentChannel = mapping(current.channel);
    const channelPath = pointer(path, 'channel');
    if (previousChannel.address !== currentChannel.address)
      diff.breaking(
        'operation-address-changed',
        channelPath,
        'This operation points to a new address.',
      );
    else if (
      typeof previousChannel.address !== 'string' &&
      operationChannelIdentity(oldDocument, name, previous) !==
        operationChannelIdentity(newDocument, name, current)
    )
      diff.review(
        'operation-channel-identity-changed',
        channelPath,
        'The operation now refers to a different channel without an explicit address.',
      );
    diff.residual(
      channelWithoutDocumentation(previousChannel),
      channelWithoutDocumentation(currentChannel),
      channelPath,
      ['address', 'messages'],
    );
    if (previous.action !== current.action)
      diff.breaking(
        'operation-direction-changed',
        pointer(path, 'action'),
        'This operation changed direction.',
      );
    if (previous.action === 'send' || previous.action === 'receive') {
      const before = operationMessages(previous);
      const after = operationMessages(current);
      const messagePath = pointer(path, 'messages');
      compareMessages(diff, before, after, messagePath, previous.action);
      for (const name of after.keys()) {
        if (!before.has(name)) {
          diff.review(
            'operation-message-added',
            pointer(messagePath, name),
            'An existing operation now selects an additional message.',
          );
        }
      }
    }
    diff.residual(previous, current, path, [
      'action',
      'channel',
      'messages',
      ...descriptive,
    ]);
  }
  for (const [name, operation] of Object.entries(newOperations)) {
    if (Object.hasOwn(oldOperations, name)) continue;
    const address = mapping(mapping(operation).channel).address;
    if (typeof address !== 'string') {
      diff.review(
        'operation-channel-address-unknown',
        pointer('/operations', name),
        'A new operation has no channel address. Review whether it uses an independent channel.',
      );
    } else if (oldChannels.has(address)) {
      diff.review(
        'operation-added-to-existing-channel',
        pointer('/operations', name),
        'A new operation uses an existing channel address. Review its compatibility.',
      );
    }
  }
  diff.residual(a('info'), b('info'), '/info', ['version', ...descriptive]);
  diff.residual(
    remainingDocument(oldDocument),
    remainingDocument(newDocument),
    '',
    descriptive,
  );
  return diff.findings;
}
