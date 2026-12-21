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

class Document {
  readonly value: Mapping;
  constructor(source: string, label: string) {
    this.value = parseYamlConfig(source, label);
  }

  resolve(value: unknown): unknown {
    return this.expand(value, new Set());
  }

  private expand(value: unknown, ancestors: Set<object>): unknown {
    if (!value || typeof value !== 'object') return value;
    if (ancestors.has(value)) return { $recursive: true };
    const chain = new Set(ancestors).add(value);
    if (Array.isArray(value))
      return value.map((item) => this.expand(item, chain));
    const node = mapping(value);
    if (typeof node.$ref === 'string') {
      if (!node.$ref.startsWith('#/'))
        throw new Error(`Unsupported AsyncAPI pointer "${node.$ref}".`);
      const tokens = decodeURIComponent(node.$ref.slice(2))
        .split('/')
        .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
      let target: unknown = this.value;
      for (const token of tokens) {
        if (
          !target ||
          typeof target !== 'object' ||
          !Object.hasOwn(target, token)
        ) {
          throw new Error(`Unresolved AsyncAPI pointer "${node.$ref}".`);
        }
        target = (target as Mapping)[token];
      }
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
      if (!isDeepStrictEqual(old, current))
        diff.review(
          'message-identity-ambiguous',
          location,
          'Multiple messages share the same name.',
        );
      continue;
    }
    if (direction) {
      diff.schema(
        old[0].payload,
        current[0].payload,
        pointer(location, 'payload'),
        direction,
      );
    } else if (
      !coveredMessages?.has(name) &&
      !isDeepStrictEqual(old[0].payload, current[0].payload)
    ) {
      diff.review(
        'operation-direction-unknown',
        pointer(location, 'payload'),
        'No matched operation establishes compatibility direction for this changed payload.',
      );
    }
    diff.residual(old[0], current[0], location, [
      'name',
      'payload',
      ...descriptive,
    ]);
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
    const route = mapping(previous.channel).address;
    if (
      typeof route !== 'string' ||
      route !== mapping(current.channel).address ||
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
      if (!isDeepStrictEqual(old, current))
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
    diff.residual(old[0], current[0], path, [
      'address',
      'messages',
      ...descriptive,
    ]);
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
    diff.residual(previousChannel, currentChannel, channelPath, [
      'address',
      'messages',
      ...descriptive,
    ]);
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
    mapping(
      oldDocument.resolve(
        omit(oldDocument.value, [
          'channels',
          'operations',
          'components',
          'info',
        ]),
      ),
    ),
    mapping(
      newDocument.resolve(
        omit(newDocument.value, [
          'channels',
          'operations',
          'components',
          'info',
        ]),
      ),
    ),
    '',
    descriptive,
  );
  return diff.findings;
}
