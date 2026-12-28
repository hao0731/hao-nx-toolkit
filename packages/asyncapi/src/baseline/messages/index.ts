import type { ComparisonBundle } from '../bundle';
import type { PayloadAnalyzer } from '../payload-analyzer';
import type { NativePayloadEdit } from '../payload-reconcile';
import { referencePaths } from '../payload-references';
import { pointer } from '../pointer';
import {
  observePayloadChanges,
  type ChangeObservation,
} from '../semantic/preview';
import { replyRouteChanges } from './reply-routes';
import {
  channelSelectionEvidence,
  componentSelectionEvidence,
} from './selection-evidence';
import { parserAliasEvidence, permutedAliasEvidence } from './aliases';
import { messageAnnotations } from './annotations';
import { observeMetadataChanges, observeUnusedDefaultChange } from './metadata';
import {
  operationUses,
  replyUses,
  type ResolvedOperation as Operation,
} from './uses';
import { changesDistinguishable, selectedVariants } from './variants';

function selection(use: Operation) {
  const names =
    use.selection?.map(({ names }) => names[0]) ??
    use.messages.map(([name]) => name);
  return names.map((name) => use.messageIdentities.get(name));
}

function unambiguous(use: Operation) {
  return (
    use.selectedChannels.length === 1 &&
    use.selection?.some(({ names }) => names.length !== 1) !== true
  );
}

function addressChanges(
  previous: ReturnType<typeof operationUses>,
  current: ReturnType<typeof operationUses>,
  native: readonly NativePayloadEdit[],
): ChangeObservation[] {
  const byRoute = new Map<
    string,
    {
      path: string;
      names: string[];
      before: Operation;
      after: Operation;
      aliases: Set<string>;
    }
  >();
  for (const [operation, after] of current) {
    const before = previous.get(operation);
    if (!before || before.channel.address === after.channel.address) continue;
    const channel = after.selectedChannels[0];
    const operationPath =
      '/operations' + pointer(operation) + '/channel/address';
    const path =
      channel !== undefined && channel === before.selectedChannels[0]
        ? '/channels' + pointer(channel) + '/address'
        : operationPath;
    const aliases = [...before.channelPaths, ...after.channelPaths].map(
      (alias) => alias + '/address',
    );
    const hasScopedOverride = native.some(
      (edit) =>
        edit.override !== undefined &&
        edit.path.startsWith('/operations/') &&
        aliases.includes(edit.path),
    );
    const key = JSON.stringify([
      path,
      before.channel.address,
      after.channel.address,
      hasScopedOverride ? operation : null,
    ]);
    const change = byRoute.get(key) ?? {
      path,
      names: [],
      before,
      after,
      aliases: new Set<string>([path]),
    };
    change.names.push(operation);
    aliases.forEach((alias) => change.aliases.add(alias));
    byRoute.set(key, change);
  }
  return [...byRoute.values()].map(
    ({ path, names, before, after, aliases }) => ({
      operation: names[0],
      message: after.selectedChannels[0] ?? '',
      direction:
        before.direction === after.direction ? after.direction : undefined,
      payloadPath: path,
      reportPath: path,
      before: before.channel.address,
      after: after.channel.address,
      paths: [''],
      representationOnly: false,
      verdict: {
        result: 'incompatible',
        path: '',
        coveredPaths: [''],
        ruleId: 'channel-address-changed',
        reason: `The channel address changed from "${String(before.channel.address)}" to "${String(after.channel.address)}" for ${names.join(', ')}.`,
      },
      native: native
        .filter((edit) => aliases.has(edit.path))
        .map((edit) => ({
          edit,
          applicable: true,
          scopedPaths: [''],
        })),
    }),
  );
}

function observeSelections(
  baseline: ComparisonBundle,
  revision: ComparisonBundle,
  previous: ReadonlyMap<string, Operation>,
  current: ReadonlyMap<string, Operation>,
  native: readonly NativePayloadEdit[],
  reply: boolean,
): ChangeObservation[] {
  const results: ChangeObservation[] = [];
  for (const [operation, after] of current) {
    const before = previous.get(operation);
    if (!before?.direction || before.direction !== after.direction) continue;
    const oldMessages = selection(before);
    const newMessages = selection(after);
    const path =
      '/operations' +
      pointer(operation) +
      (reply ? '/reply/messages' : '/messages');
    const positional = native.filter((edit) => {
      if (edit.path === path) return true;
      if (!edit.path.startsWith(path + '/')) return false;
      const [index] = edit.path.slice(path.length + 1).split('/');
      return (
        before.selection?.[Number(index)]?.names[0] !==
        after.selection?.[Number(index)]?.names[0]
      );
    });
    const expanded = newMessages.some((name) => !oldMessages.includes(name));
    const narrowed = oldMessages.some((name) => !newMessages.includes(name));
    const equivalent = !expanded && !narrowed;
    const resolved = unambiguous(before) && unambiguous(after);
    const references = {
      before: baseline.references,
      after: revision.references,
    };
    const evidence = [
      ...positional.map((edit) => ({
        edit,
        applicable: true,
        scopedPaths: [edit.path.slice(path.length)],
      })),
      ...channelSelectionEvidence(before, after, previous, current, native),
      ...componentSelectionEvidence(
        references,
        before,
        after,
        operation,
        reply,
        native,
      ),
      ...(equivalent && resolved
        ? parserAliasEvidence(references, before, after, native)
        : []),
      ...(resolved
        ? permutedAliasEvidence(
            references,
            before,
            after,
            operation,
            reply,
            native.filter((edit) => !positional.includes(edit)),
          )
        : []),
    ];
    if (
      !evidence.length &&
      oldMessages.length === newMessages.length &&
      oldMessages.every((name, index) => name === newMessages[index])
    )
      continue;
    const result =
      !resolved ||
      (!equivalent &&
        !changesDistinguishable(
          selectedVariants(baseline.document, before),
          selectedVariants(revision.document, after),
        ))
        ? 'unknown'
        : (after.direction === 'send' ? expanded : narrowed)
          ? 'incompatible'
          : 'compatible';
    results.push({
      operation,
      message: after.selectedChannels[0] ?? '',
      direction: after.direction,
      payloadPath: path,
      reportPath: path,
      before:
        before.selection === undefined
          ? Object.fromEntries(before.messageIdentities)
          : oldMessages,
      after:
        after.selection === undefined
          ? Object.fromEntries(after.messageIdentities)
          : newMessages,
      paths: [''],
      representationOnly: equivalent || result === 'unknown',
      verdict: {
        result,
        path: '',
        coveredPaths: [''],
        ruleId: 'operation-message-selection',
        reason:
          result === 'unknown'
            ? 'The operation message selection could not be resolved uniquely.'
            : equivalent
              ? 'The operation selects an equivalent set of messages.'
              : reply
                ? `The ${after.direction === 'send' ? 'receive' : 'send'} operation's selected replies changed in the ${after.direction} direction.`
                : `The ${after.direction} operation's selected messages changed.`,
      },
      native: evidence,
    });
  }
  return results;
}

export function observeMessageChanges(
  baseline: ComparisonBundle,
  revision: ComparisonBundle,
  native: readonly NativePayloadEdit[],
  analyzer: PayloadAnalyzer,
) {
  const previous = operationUses(baseline.document, baseline.references);
  const current = operationUses(revision.document, revision.references);
  const previousReplies = replyUses(baseline.document, baseline.references);
  const currentReplies = replyUses(revision.document, revision.references);
  const { observations: results } = observePayloadChanges(
    baseline,
    revision,
    analyzer,
    native,
    'headers',
  );
  for (const [operation, after] of current) {
    const before = previous.get(operation);
    if (!before?.direction || !after.direction) continue;
    results.push(
      ...messageAnnotations(
        baseline,
        revision,
        operation,
        before,
        after,
        native,
      ),
    );
    const operationPath = '/operations' + pointer(operation);
    if (before.direction !== after.direction) {
      const path = operationPath + '/action';
      const aliases = new Set([
        path,
        ...referencePaths(
          baseline.references,
          ['operations', operation, 'action'],
          '',
        ),
        ...referencePaths(
          revision.references,
          ['operations', operation, 'action'],
          '',
        ),
      ]);
      results.push({
        operation,
        message: after.selectedChannels[0] ?? '',
        direction: after.direction,
        payloadPath: path,
        reportPath: path,
        before: before.direction,
        after: after.direction,
        paths: [''],
        representationOnly: false,
        verdict: {
          result: 'incompatible',
          path: '',
          coveredPaths: [''],
          ruleId: 'operation-action-changed',
          reason: `The operation on "${String(after.channel.address ?? after.selectedChannels[0])}" changed from ${before.direction} to ${after.direction}.`,
        },
        native: native
          .filter((edit) => aliases.has(edit.path))
          .map((edit) => ({
            edit,
            applicable: true,
            scopedPaths: [''],
          })),
      });
      continue;
    }
  }
  results.push(
    ...observeSelections(baseline, revision, previous, current, native, false),
  );
  results.push(
    ...observeSelections(
      baseline,
      revision,
      previousReplies,
      currentReplies,
      native,
      true,
    ),
  );
  results.push(
    ...observeUnusedDefaultChange(
      baseline,
      revision,
      [previous, previousReplies],
      [current, currentReplies],
      native,
    ),
    ...observeMetadataChanges(
      baseline,
      revision,
      previous,
      current,
      native,
      false,
    ),
    ...observeMetadataChanges(
      baseline,
      revision,
      previousReplies,
      currentReplies,
      native,
      true,
    ),
  );
  return {
    addresses: addressChanges(previous, current, native),
    messages: [...results, ...replyRouteChanges(baseline, revision, native)],
  };
}
