import { localPointer, referencePaths } from '../payload-references';
import { pointer } from '../pointer';
import type { PayloadDirection } from '../payload-analyzer';

type Document = Record<string, unknown>;

export function record(value: unknown): Document | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Document)
    : undefined;
}

function resolve(document: Document, value: unknown): Document | undefined {
  let current = record(value);
  const seen = new Set<Document>();
  while (current && typeof current.$ref === 'string') {
    const target = localPointer(current.$ref);
    if (!target || seen.has(current)) return undefined;
    seen.add(current);
    current = target.reduce<Document | undefined>(
      (parent, key) =>
        parent && Object.hasOwn(parent, key) ? record(parent[key]) : undefined,
      document,
    );
  }
  return current;
}

export function resolveSchema(document: Document, value: unknown): unknown {
  return record(value) ? resolve(document, value) : value;
}

export type ResolvedOperation = {
  direction?: PayloadDirection;
  channel: Document;
  channelPaths: string[];
  selectedChannels: string[];
  messages: (readonly [string, Document | undefined])[];
  messageIdentities: Map<string, string>;
  selection?: { index: string; names: string[] }[];
};

export function operationReplies(document: Document) {
  const replies = new Map<
    string,
    {
      action: PayloadDirection;
      channel: Document | undefined;
      definition: Document;
      address: unknown;
    }
  >();
  for (const [operation, candidate] of Object.entries(
    record(document.operations) ?? {},
  )) {
    const definition = resolve(document, candidate);
    const action = definition?.action;
    if (action !== 'send' && action !== 'receive') continue;
    const reply = resolve(document, definition?.reply);
    if (reply) {
      replies.set(operation, {
        action,
        definition: reply,
        address: resolve(document, reply.address)?.location,
        channel: resolve(document, reply.channel),
      });
    }
  }
  return replies;
}

function documentChannels(document: Document) {
  return Object.entries(record(document.channels) ?? {}).map(
    ([key, value]) => [key, resolve(document, value)] as const,
  );
}

function resolveUse(
  document: Document,
  references: Document,
  channels: ReturnType<typeof documentChannels>,
  definition: Document,
  operationPath: string[],
  direction?: PayloadDirection,
): ResolvedOperation | undefined {
  const channel = resolve(document, definition.channel);
  if (!channel) return undefined;
  const channelNames = channels
    .filter(([, value]) => value === channel)
    .map(([name]) => name);
  const messages = Object.entries(record(channel.messages) ?? {}).map(
    ([key, value]) => [key, resolve(document, value)] as const,
  );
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
          .filter(([, value]) => resolved !== undefined && value === resolved)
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
  const messageIdentities = new Map(
    messages.map(([name]) => [
      name,
      referencePaths(
        references,
        [...operationPath, 'channel', 'messages', name],
        '',
      ).at(-1) ??
        (selectedChannels.length === 1
          ? '/channels' + pointer(selectedChannels[0])
          : operationPath.map(pointer).join('')) +
          '/messages' +
          pointer(name),
    ]),
  );
  return {
    direction,
    channel,
    channelPaths,
    selectedChannels,
    messages,
    messageIdentities,
    selection,
  };
}

export function operationUses(document: Document, references: Document) {
  const channels = documentChannels(document);
  const operations = new Map<string, ResolvedOperation>();
  for (const [operation, candidate] of Object.entries(
    record(document.operations) ?? {},
  )) {
    const definition = resolve(document, candidate);
    if (!definition) continue;
    const action = definition.action;
    const use = resolveUse(
      document,
      references,
      channels,
      definition,
      ['operations', operation],
      action === 'send' || action === 'receive' ? action : undefined,
    );
    if (use) operations.set(operation, use);
  }
  return operations;
}

export function replyUses(document: Document, references: Document) {
  const channels = documentChannels(document);
  const uses = new Map<string, ResolvedOperation>();
  for (const [operation, { action, definition }] of operationReplies(
    document,
  )) {
    const use = resolveUse(
      document,
      references,
      channels,
      definition,
      ['operations', operation, 'reply'],
      action === 'send' ? 'receive' : 'send',
    );
    if (use) uses.set(operation, use);
  }
  return uses;
}
