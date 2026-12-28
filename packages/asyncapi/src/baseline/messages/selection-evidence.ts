import type { NativePayloadEdit } from '../payload-reconcile';
import { pointer } from '../pointer';
import type { ChangeObservation } from '../semantic/preview';
import type { ResolvedOperation } from './uses';

type Operation = ResolvedOperation;

function channelPaths(use: Operation) {
  return [
    ...use.channelPaths,
    ...use.selectedChannels.map((name) => '/channels' + pointer(name)),
  ];
}

function membershipPaths(
  use: Operation,
  other: Operation,
  operations: ReadonlyMap<string, Operation>,
) {
  const primary = new Set(channelPaths(use));
  const aliases = new Set(primary);
  for (const candidate of operations.values()) {
    if (candidate.channel !== use.channel) continue;
    channelPaths(candidate).forEach((path) => aliases.add(path));
  }

  const existing = new Set(other.messages.map(([name]) => name));
  const selected =
    use.selection?.flatMap(({ index, names }) =>
      names.map((name) => [name, index] as const),
    ) ?? use.messages.map(([name]) => [name, name] as const);
  return new Map(
    selected.flatMap(([name, position]) =>
      existing.has(name)
        ? []
        : [...aliases].map(
            (path) =>
              [
                path + '/messages' + pointer(name),
                { applicable: primary.has(path), relative: pointer(position) },
              ] as const,
          ),
    ),
  );
}

export function channelSelectionEvidence(
  before: Operation,
  after: Operation,
  previous: ReadonlyMap<string, Operation>,
  current: ReadonlyMap<string, Operation>,
  native: readonly NativePayloadEdit[],
): ChangeObservation['native'] {
  const removed = membershipPaths(before, after, previous);
  const added = membershipPaths(after, before, current);
  return native.flatMap((edit) => {
    const source =
      edit.action === 'add'
        ? added
        : edit.action === 'remove'
          ? removed
          : undefined;
    const evidence = source?.get(edit.path);
    return evidence
      ? [
          {
            edit,
            applicable: evidence.applicable,
            scopedPaths: evidence.applicable ? [evidence.relative] : [],
          },
        ]
      : [];
  });
}
