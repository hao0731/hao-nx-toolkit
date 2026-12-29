import type { ComparisonBundle } from '../bundle';
import type { NativePayloadEdit } from '../payload-reconcile';
import { referencePaths } from '../payload-references';
import { pointer } from '../pointer';
import type { ChangeObservation } from '../semantic/preview';
import { operationReplies, record } from './uses';

export function replyRouteChanges(
  baseline: ComparisonBundle,
  revision: ComparisonBundle,
  native: readonly NativePayloadEdit[],
): ChangeObservation[] {
  const previous = operationReplies(baseline.document);
  const current = operationReplies(revision.document);
  const changes: ChangeObservation[] = [];
  for (const [operation, before] of previous) {
    if (!Object.hasOwn(record(revision.document.operations) ?? {}, operation))
      continue;
    const after = current.get(operation);
    const oldChannelAddress = before.channel?.address;
    const newChannelAddress = after?.channel?.address;
    const dynamicChanged = before.address !== after?.address;
    if (after && !dynamicChanged && oldChannelAddress === newChannelAddress)
      continue;

    const removed = after === undefined;
    const fixed =
      before.address === undefined &&
      after?.address === undefined &&
      typeof oldChannelAddress === 'string' &&
      typeof newChannelAddress === 'string';
    const review = !removed && !fixed;
    const reply = ['operations', operation, 'reply'];
    const address = [...reply, 'address', 'location'];
    const channelAddress = [...reply, 'channel', 'address'];
    const origin = removed ? reply : dynamicChanged ? address : channelAddress;
    const path = origin.map(pointer).join('');
    const origins =
      dynamicChanged && !removed
        ? [address, [...reply, 'address'], channelAddress]
        : [origin];
    const aliases = new Set(
      origins.flatMap((source) => [
        source.map(pointer).join(''),
        ...referencePaths(baseline.references, source, ''),
        ...referencePaths(revision.references, source, ''),
      ]),
    );
    const oldValue = removed
      ? before.definition
      : dynamicChanged
        ? before.address
        : oldChannelAddress;
    const newValue = dynamicChanged ? after?.address : newChannelAddress;
    const parent = `The ${before.action} operation's reply`;
    changes.push({
      operation,
      message: '',
      direction: before.action === 'send' ? 'receive' : 'send',
      payloadPath: path,
      reportPath: path,
      before: oldValue,
      after: newValue,
      paths: [''],
      representationOnly: review,
      verdict: {
        result: review ? 'unknown' : 'incompatible',
        path: '',
        coveredPaths: [''],
        ruleId: removed
          ? 'operation-reply-removed'
          : review
            ? 'reply-route-unresolved'
            : 'reply-channel-address-changed',
        reason: removed
          ? `${parent} was removed.`
          : `${parent} ${review ? 'route' : 'destination'} changed from "${String(oldValue)}" to "${String(newValue)}"${review ? ' and its compatibility could not be established.' : '.'}`,
      },
      native: native
        .filter((edit) => aliases.has(edit.path))
        .map((edit) => ({ edit, applicable: true, scopedPaths: [''] })),
    });
  }
  return changes;
}
