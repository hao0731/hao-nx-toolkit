import { pointer } from '../pointer';
import { pathsOverlap, type ChangeObservation } from '../semantic/preview';
import type { overlappingChanges } from './variants';

type Identity = string | undefined;
type Selection = Record<string, Identity> | Identity[];
type Entries = [string, Identity][];
type Result = ChangeObservation['verdict']['result'];
type Partition = {
  result: Result;
  removed: Entries;
  added: Entries;
  independentRemoval?: boolean;
};

function partitionListCoverage(
  changes: Partition[],
  scopes: NonNullable<ChangeObservation['selectionListScopes']>,
): (Partition & { includesListEdit: boolean })[] {
  const partitions = changes.flatMap<Partition & { includesListEdit: boolean }>(
    ({ result, removed, added, independentRemoval }) =>
      [true, false].flatMap((includesListEdit) => {
        const removedMembers = removed.filter(
          ([slot]) =>
            scopes.before.includes(pointer(slot)) === includesListEdit,
        );
        const addedMembers = added.filter(
          ([slot]) => scopes.after.includes(pointer(slot)) === includesListEdit,
        );
        return removedMembers.length || addedMembers.length
          ? [
              {
                result,
                removed: removedMembers,
                added: addedMembers,
                includesListEdit,
                independentRemoval,
              },
            ]
          : [];
      }),
  );
  if (!partitions.some(({ includesListEdit }) => includesListEdit)) {
    partitions.push({
      result: 'compatible',
      removed: [],
      added: [],
      includesListEdit: true,
    });
  }
  return partitions;
}

function partitionEvidence(
  observation: ChangeObservation,
  {
    removed,
    added,
    result,
    includesListEdit,
  }: Partition & {
    includesListEdit: boolean;
  },
  carriesAliasEvidence: boolean,
): ChangeObservation['native'] {
  const { native, reportPath, selectionListScopes } = observation;
  return native.flatMap(({ edit, applicable, scopedPaths }) => {
    if (edit.path === reportPath && selectionListScopes)
      return includesListEdit ? [{ edit, applicable, scopedPaths }] : [];
    if (!scopedPaths.length) {
      // Proven representation changes belong to the comparison of the list
      // itself, regardless of which member produced each partition's verdict.
      const retain = applicable ? carriesAliasEvidence : result === 'unknown';
      return retain ? [{ edit, applicable, scopedPaths }] : [];
    }

    const slots =
      edit.action === 'add'
        ? added
        : edit.action === 'remove'
          ? removed
          : [...removed, ...added];
    const scopes = scopedPaths.filter((scope) =>
      slots.some(([slot]) => pathsOverlap(pointer(slot), scope)),
    );
    return scopes.length ? [{ edit, applicable, scopedPaths: scopes }] : [];
  });
}

function hasOverrideOnSharedSlot(
  evidence: ChangeObservation['native'],
  removed: Entries,
  added: Entries,
) {
  const addedSlots = new Set(added.map(([slot]) => slot));
  const sharedSlots = removed
    .map(([slot]) => slot)
    .filter((slot) => addedSlots.has(slot));
  return evidence.some(
    ({ edit, applicable, scopedPaths }) =>
      applicable &&
      edit.override !== undefined &&
      edit.action !== 'edit' &&
      scopedPaths.some((scope) =>
        sharedSlots.some((slot) => pathsOverlap(pointer(slot), scope)),
      ),
  );
}

export function partitionSelection(
  observation: ChangeObservation,
  before: Selection,
  after: Selection,
  overlaps: ReturnType<typeof overlappingChanges>,
  channelEvidence: ChangeObservation['native'],
): ChangeObservation[] {
  const oldIdentities = new Set(Object.values(before));
  const newIdentities = new Set(Object.values(after));
  const removed = Object.entries(before).filter(
    ([, identity]) => !newIdentities.has(identity),
  );
  const added = Object.entries(after).filter(
    ([, identity]) => !oldIdentities.has(identity),
  );
  const classified = new Map<Result, { removed: Entries; added: Entries }>([
    ['incompatible', { removed: [], added: [] }],
    ['unknown', { removed: [], added: [] }],
    ['compatible', { removed: [], added: [] }],
  ]);

  for (const [side, entries, direction] of [
    ['removed', removed, 'receive'],
    ['added', added, 'send'],
  ] as const) {
    for (const entry of entries) {
      const result = overlaps[side].has(entry[1])
        ? 'unknown'
        : observation.direction === direction
          ? 'incompatible'
          : 'compatible';
      classified.get(result)?.[side].push(entry);
    }
  }
  const independent = (entry: Entries[number]) =>
    !overlaps.possibleReplacements.has(entry[1]) &&
    channelEvidence.some(
      ({ edit, scopedPaths }) =>
        edit.action === 'remove' &&
        edit.type === 'breaking' &&
        scopedPaths.includes(pointer(entry[0])),
    );
  const changes = [...classified].flatMap<Partition>(([result, change]) => {
    let { removed } = change;
    const { added } = change;
    const independentRemovals =
      result === 'unknown' ? removed.filter(independent) : [];
    const partitions: Partition[] = [];
    if (independentRemovals.length) {
      partitions.push({
        result,
        removed: independentRemovals,
        added: [],
        independentRemoval: true,
      });
      removed = removed.filter((entry) => !independentRemovals.includes(entry));
    }
    if (!removed.length && !added.length) return partitions;
    // An addition or removal override can cover one side of a replacement
    // even when both messages occupy the same position in an explicit list.
    if (
      result === 'unknown' &&
      hasOverrideOnSharedSlot(observation.native, removed, added)
    )
      return [
        ...partitions,
        { result, removed, added: [] },
        { result, removed: [], added },
      ];
    return [...partitions, { result, removed, added }];
  });
  const listScopes = observation.native.some(
    ({ edit }) => edit.path === observation.reportPath,
  )
    ? observation.selectionListScopes
    : undefined;
  const partitions = listScopes
    ? partitionListCoverage(changes, listScopes)
    : changes.map((change) => ({ ...change, includesListEdit: false }));
  if (partitions.length < 2 && !partitions[0]?.independentRemoval)
    return [observation];

  const oneSidedListChange = listScopes && (!removed.length || !added.length);
  // Keep the original slots so positional overrides still target the same
  // message when another variant is governed by an independent verdict.
  const listPartition = partitions.findIndex(
    ({ includesListEdit }) => includesListEdit,
  );
  const aliasPartition = Math.max(listPartition, 0);
  return partitions.map((partition, index) => {
    const { result, removed, added, includesListEdit, independentRemoval } =
      partition;
    const representationOnly = !removed.length && !added.length;
    return {
      ...observation,
      before: Object.fromEntries(removed),
      after: Object.fromEntries(added),
      // A genuine channel member can disappear during a selection change.
      // Preserve its native removal decision even when the variant overlaps.
      representationOnly:
        representationOnly ||
        (result === 'unknown' &&
          !independentRemoval &&
          (!oneSidedListChange || includesListEdit)),
      verdict: {
        ...observation.verdict,
        result,
        reason: representationOnly
          ? 'The message list did not independently change the selected variants.'
          : result === 'unknown'
            ? observation.verdict.reason
            : `A distinguishable message changed the operation's selection in the ${observation.direction} direction.`,
      },
      native: partitionEvidence(
        observation,
        partition,
        index === aliasPartition,
      ),
    };
  });
}
