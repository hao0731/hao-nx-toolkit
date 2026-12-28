import type { ComparisonBundle } from '../bundle';
import {
  operationUses,
  record,
  replyUses,
  resolveSchema,
  type ResolvedOperation as Operation,
} from '../messages/uses';
import type { PayloadAnalyzer } from '../payload-analyzer';
import type { NativePayloadEdit } from '../payload-reconcile';
import { referencePaths } from '../payload-references';
import { pointer } from '../pointer';
import { schemaValuesEqual } from '../schema/equality';
import type { ChangeObservation } from '../semantic/preview';
import {
  observation,
  unsupportedBindingChanges,
  type Route,
  type Source,
} from './observations';

function selectedMessages(use: Operation) {
  const definitions = new Map(use.messages);
  const selected = use.selection?.flatMap(({ names }) =>
    names.length === 1 ? names : [],
  ) ?? [...definitions.keys()];
  return new Map(selected.map((name) => [name, definitions.get(name)]));
}

function* matchedMessages(before: Operation, after: Operation) {
  const oldMessages = selectedMessages(before);
  const newMessages = selectedMessages(after);
  const oldAliases = [...oldMessages.keys()].filter(
    (name) => !newMessages.has(name),
  );
  const newAliases = [...newMessages.keys()].filter(
    (name) => !oldMessages.has(name),
  );

  for (const [name, definition] of newMessages) {
    let oldName = name;
    if (!oldMessages.has(name)) {
      const identity = after.messageIdentities.get(name);
      if (identity === undefined) continue;
      const matches = oldAliases.filter(
        (alias) => before.messageIdentities.get(alias) === identity,
      );
      if (
        matches.length !== 1 ||
        newAliases.some(
          (alias) =>
            alias !== name && after.messageIdentities.get(alias) === identity,
        )
      )
        continue;
      oldName = matches[0];
    }
    const oldDefinition = oldMessages.get(oldName);
    if (oldDefinition && definition)
      yield { name, oldName, definition, oldDefinition };
  }
}

function exchangeOrigin(operation: string, reply: boolean) {
  return reply ? ['operations', operation, 'reply'] : ['operations', operation];
}

function channelOrigins(operation: string, use: Operation, reply: boolean) {
  const channel = ['channels', use.selectedChannels[0]];
  const exchange = [...exchangeOrigin(operation, reply), 'channel'];
  return reply ? [exchange, channel] : [channel, exchange];
}

function messageOrigins(
  operation: string,
  use: Operation,
  message: string,
  reply: boolean,
) {
  return [
    ...channelOrigins(operation, use, reply).map((origin) => [
      ...origin,
      'messages',
      message,
    ]),
    ...(use.selection ?? [])
      .filter(({ names }) => names.length === 1 && names[0] === message)
      .map(({ index }) => [
        ...exchangeOrigin(operation, reply),
        'messages',
        index,
      ]),
  ];
}

function serverUses(
  bundle: ComparisonBundle,
  operation: string,
  use: Operation,
  reply: boolean,
) {
  const selected =
    Array.isArray(use.channel.servers) && use.channel.servers.length
      ? use.channel.servers
      : undefined;
  const originsByServer = new Map<string, string[][]>();
  if (selected) {
    selected.forEach((_, index) => {
      const origins = channelOrigins(operation, use, reply).map((origin) => [
        ...origin,
        'servers',
        String(index),
      ]);
      for (const alias of referencePaths(bundle.references, origins[0], ''))
        originsByServer.set(alias, [
          ...(originsByServer.get(alias) ?? []),
          ...origins,
        ]);
    });
  }

  const servers = new Map<string, { source: Source; bindings: unknown }>();
  for (const [name, value] of Object.entries(
    record(bundle.document.servers) ?? {},
  )) {
    const origin = ['servers', name];
    const aliases = originsByServer.get(origin.map(pointer).join(''));
    if (selected && !aliases) continue;
    const server = record(resolveSchema(bundle.document, value));
    servers.set(name, {
      bindings: server?.bindings,
      source: { bundle, origins: [origin, ...(aliases ?? [])] },
    });
  }
  return servers;
}

function version(binding: Record<string, unknown>, latest: string) {
  const declared = binding.bindingVersion;
  return declared === undefined || declared === 'latest' ? latest : declared;
}

function kafkaKeyChanges(
  route: Route,
  sources: [Source, Source],
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  analyzer: PayloadAnalyzer,
  native: readonly NativePayloadEdit[],
) {
  if (
    version(before, '0.5.0') !== '0.5.0' ||
    version(after, '0.5.0') !== '0.5.0'
  )
    return undefined;
  const oldKey = resolveSchema(sources[0].bundle.document, before.key);
  const newKey = resolveSchema(sources[1].bundle.document, after.key);
  if (
    (before.key !== undefined && oldKey === undefined) ||
    (after.key !== undefined && newKey === undefined)
  )
    return undefined;
  if (schemaValuesEqual(oldKey, newKey)) return [];
  return analyzer
    .analyze({ before: oldKey, after: newKey, direction: route.direction })
    .map((verdict) =>
      observation(
        route,
        sources,
        '/bindings/kafka/key',
        [oldKey, newKey],
        {
          ...verdict,
          ruleId: verdict.ruleId.replace(/^payload-/, 'kafka-key-'),
          reason: `Kafka message key schema. ${verdict.reason.replace(/\bpayload\b/gi, 'key')}`,
        },
        native,
      ),
    );
}

function destination(binding: Record<string, unknown>) {
  if (binding.is === 'queue') return 'queue';
  if (binding.is === undefined || binding.is === 'routingKey')
    return 'exchange';
  return undefined;
}

function amqpDestinationChange(
  route: Route,
  sources: [Source, Source],
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  native: readonly NativePayloadEdit[],
) {
  const kind = destination(after);
  if (
    kind === undefined ||
    kind !== destination(before) ||
    version(before, '0.3.0') !== '0.3.0' ||
    version(after, '0.3.0') !== '0.3.0'
  )
    return undefined;

  const oldName = record(before[kind])?.name;
  const newName = record(after[kind])?.name;
  if (
    typeof oldName !== 'string' ||
    typeof newName !== 'string' ||
    oldName.length === 0 ||
    newName.length === 0 ||
    oldName === newName
  )
    return undefined;
  const path = '/bindings/amqp/' + kind + '/name';
  return {
    path,
    finding: observation(
      route,
      sources,
      path,
      [oldName, newName],
      {
        result: 'incompatible',
        path: '',
        coveredPaths: [''],
        ruleId: 'amqp-destination-changed',
        reason: `AMQP ${kind} changed from "${oldName}" to "${newName}".`,
      },
      native,
    ),
  };
}

function observeExchangeBindings(
  baseline: ComparisonBundle,
  revision: ComparisonBundle,
  native: readonly NativePayloadEdit[],
  analyzer: PayloadAnalyzer,
  reply: boolean,
): ChangeObservation[] {
  const exchanges = reply ? replyUses : operationUses;
  const previous = exchanges(baseline.document, baseline.references);
  const current = exchanges(revision.document, revision.references);
  const findings: ChangeObservation[] = [];
  for (const [operation, after] of current) {
    const before = previous.get(operation);
    if (
      !after.direction ||
      before?.direction !== after.direction ||
      before.selectedChannels.length !== 1 ||
      after.selectedChannels.length !== 1
    )
      continue;

    const route = {
      operation,
      reply,
      direction: after.direction,
      channel: after.selectedChannels[0],
      address: after.channel.address,
    };
    const channelRoute = { ...route, message: route.channel };
    const channelSources: [Source, Source] = [
      { bundle: baseline, origins: channelOrigins(operation, before, reply) },
      { bundle: revision, origins: channelOrigins(operation, after, reply) },
    ];
    const oldAmqp = record(record(before.channel.bindings)?.amqp);
    const newAmqp = record(record(after.channel.bindings)?.amqp);
    const destination =
      oldAmqp && newAmqp
        ? amqpDestinationChange(
            channelRoute,
            channelSources,
            oldAmqp,
            newAmqp,
            native,
          )
        : undefined;
    if (destination) findings.push(destination.finding);
    findings.push(
      ...unsupportedBindingChanges(
        channelRoute,
        channelSources,
        [before.channel.bindings, after.channel.bindings],
        destination ? [destination.path] : [],
        native,
      ),
    );

    if (!reply) {
      const origin = ['operations', operation];
      const oldOperation = record(
        resolveSchema(
          baseline.document,
          record(baseline.document.operations)?.[operation],
        ),
      );
      const newOperation = record(
        resolveSchema(
          revision.document,
          record(revision.document.operations)?.[operation],
        ),
      );
      findings.push(
        ...unsupportedBindingChanges(
          channelRoute,
          [
            { bundle: baseline, origins: [origin] },
            { bundle: revision, origins: [origin] },
          ],
          [oldOperation?.bindings, newOperation?.bindings],
          [],
          native,
        ),
      );
    }

    const oldServers = serverUses(baseline, operation, before, reply);
    for (const [name, server] of serverUses(
      revision,
      operation,
      after,
      reply,
    )) {
      const oldServer = oldServers.get(name);
      if (!oldServer) continue;
      findings.push(
        ...unsupportedBindingChanges(
          channelRoute,
          [oldServer.source, server.source],
          [oldServer.bindings, server.bindings],
          [],
          native,
        ),
      );
    }

    for (const {
      name: message,
      oldName,
      definition,
      oldDefinition,
    } of matchedMessages(before, after)) {
      const messageRoute = { ...route, message };
      const messageSources: [Source, Source] = [
        {
          bundle: baseline,
          origins: messageOrigins(operation, before, oldName, reply),
        },
        {
          bundle: revision,
          origins: messageOrigins(operation, after, message, reply),
        },
      ];
      const oldKafka = record(record(oldDefinition.bindings)?.kafka);
      const newKafka = record(record(definition.bindings)?.kafka);
      const key =
        oldKafka && newKafka
          ? kafkaKeyChanges(
              messageRoute,
              messageSources,
              oldKafka,
              newKafka,
              analyzer,
              native,
            )
          : undefined;
      if (key) findings.push(...key);
      findings.push(
        ...unsupportedBindingChanges(
          messageRoute,
          messageSources,
          [oldDefinition.bindings, definition.bindings],
          key ? ['/bindings/kafka/key'] : [],
          native,
        ),
      );
    }
  }
  return findings;
}

export function observeBindingChanges(
  baseline: ComparisonBundle,
  revision: ComparisonBundle,
  native: readonly NativePayloadEdit[],
  analyzer: PayloadAnalyzer,
): ChangeObservation[] {
  return [false, true].flatMap((reply) =>
    observeExchangeBindings(baseline, revision, native, analyzer, reply),
  );
}
