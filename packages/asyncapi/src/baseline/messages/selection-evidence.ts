import {
  isComponentMembershipChange,
  type PayloadReferenceDocuments,
} from '../payload-references';
import type { NativePayloadEdit } from '../payload-reconcile';
import { messageSchemaDefinitionPaths } from './definition-evidence';
import { pointer } from '../pointer';
import type { ChangeObservation } from '../semantic/preview';
import { messageAttributePaths } from './annotations';
import { record, type ResolvedOperation } from './uses';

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

function selectedPositions(use: Operation) {
  return (
    use.selection?.flatMap(({ index, names }) =>
      names.length === 1 ? [[names[0], index] as const] : [],
    ) ?? use.messages.map(([name]) => [name, name] as const)
  );
}

function selectedReferencePaths(
  references: PayloadReferenceDocuments['before'],
  use: Operation,
  other: Operation,
  operation: string,
  reply: boolean,
) {
  const paths = new Map<string, Set<string>>();
  if (use.selectedChannels.length !== 1) return paths;

  const previousIdentities = new Set(
    selectedPositions(other).map(([name]) => other.messageIdentities.get(name)),
  );
  for (const [name, position] of selectedPositions(use)) {
    const messagePaths = messageAttributePaths(
      references,
      use,
      operation,
      name,
      '',
      reply,
    );
    const identity = use.messageIdentities.get(name);
    const schemaPaths =
      identity !== undefined && !previousIdentities.has(identity)
        ? messageSchemaDefinitionPaths(references, messagePaths)
        : [];
    for (const path of [...messagePaths, ...schemaPaths]) {
      const scopes = paths.get(path) ?? new Set<string>();
      scopes.add(pointer(position));
      paths.set(path, scopes);
    }
  }
  return paths;
}

function componentMembers(
  references: PayloadReferenceDocuments,
  path: string,
  action: NativePayloadEdit['action'],
): string[] {
  if (!definitionParents.has(path)) return [path];
  const [source, other] =
    action === 'add'
      ? [references.after, references.before]
      : [references.before, references.after];
  const components = record(source.components);
  const section = path.split('/')[2];
  const previous =
    section === undefined
      ? other.components
      : record(other.components)?.[section];
  if (!components || previous !== undefined) return [];

  const sections = section === undefined ? Object.keys(components) : [section];
  const members: string[] = [];
  for (const name of sections) {
    if (name !== 'messages' && name !== 'schemas') return [];
    const entries = Object.keys(record(components[name]) ?? {});
    if (!entries.length) return [];
    members.push(
      ...entries.map((entry) => '/components' + pointer(name) + pointer(entry)),
    );
  }
  return members;
}

const definitionParents = new Set([
  '/components',
  '/components/messages',
  '/components/schemas',
]);

export interface SelectionMatch {
  before: Operation;
  after: Operation;
  operation: string;
  reply: boolean;
}

export function componentSelectionEvidence(
  references: PayloadReferenceDocuments,
  matches: readonly SelectionMatch[],
  native: readonly NativePayloadEdit[],
) {
  const result = new Map<Operation, ChangeObservation['native']>();
  const membership = native.filter(
    ({ path, action }) =>
      action !== 'edit' &&
      (definitionParents.has(path) ||
        isComponentMembershipChange(references, 'messages', path, action) ||
        isComponentMembershipChange(references, 'schemas', path, action)),
  );
  if (!membership.length) return result;

  const removed = matches.map(({ before, after, operation, reply }) =>
    selectedReferencePaths(references.before, before, after, operation, reply),
  );
  const added = matches.map(({ before, after, operation, reply }) =>
    selectedReferencePaths(references.after, after, before, operation, reply),
  );
  for (const edit of membership) {
    const paths = componentMembers(references, edit.path, edit.action);
    const selected = edit.action === 'add' ? added : removed;
    if (
      !paths.length ||
      !paths.every((path) => selected.some((use) => use.has(path)))
    )
      continue;

    matches.forEach(({ after }, index) => {
      const scopes = new Set(
        paths.flatMap((path) => [...(selected[index].get(path) ?? [])]),
      );
      if (!scopes.size) return;
      const evidence = result.get(after) ?? [];
      evidence.push({ edit, applicable: true, scopedPaths: [...scopes] });
      result.set(after, evidence);
    });
  }
  return result;
}
