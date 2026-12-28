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

function mapScopes(
  components: Record<string, unknown>,
  sections: readonly string[],
  selected: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const scopes = new Set<string>();
  if (!sections.length) return scopes;

  for (const section of sections) {
    if (section !== 'messages' && section !== 'schemas') return undefined;
    const names = Object.keys(record(components[section]) ?? {});
    if (!names.length) return undefined;
    for (const name of names) {
      const entry = selected.get(
        '/components' + pointer(section) + pointer(name),
      );
      if (!entry) return undefined;
      for (const scope of entry) scopes.add(scope);
    }
  }
  return scopes;
}

const definitionParents = new Set([
  '/components',
  '/components/messages',
  '/components/schemas',
]);

export function componentSelectionEvidence(
  references: PayloadReferenceDocuments,
  before: Operation,
  after: Operation,
  operation: string,
  reply: boolean,
  native: readonly NativePayloadEdit[],
): ChangeObservation['native'] {
  const membership = native.filter(
    ({ path, action }) =>
      action !== 'edit' &&
      (definitionParents.has(path) ||
        isComponentMembershipChange(references, 'messages', path, action) ||
        isComponentMembershipChange(references, 'schemas', path, action)),
  );
  if (!membership.length) return [];
  const removed = selectedReferencePaths(
    references.before,
    before,
    after,
    operation,
    reply,
  );
  const added = selectedReferencePaths(
    references.after,
    after,
    before,
    operation,
    reply,
  );
  return membership.flatMap((edit) => {
    const [source, other, selected] =
      edit.action === 'add'
        ? [references.after, references.before, added]
        : [references.before, references.after, removed];
    const { path } = edit;
    if (definitionParents.has(path)) {
      const components = record(source.components);
      const otherComponents = record(other.components);
      const section = path.split('/')[2];
      const previous =
        section === undefined ? other.components : otherComponents?.[section];
      if (!components || previous !== undefined) return [];
      const scopes = mapScopes(
        components,
        section === undefined ? Object.keys(components) : [section],
        selected,
      );
      return scopes?.size
        ? [{ edit, applicable: true, scopedPaths: [...scopes] }]
        : [];
    }
    const scopes = selected.get(path);
    return scopes ? [{ edit, applicable: true, scopedPaths: [...scopes] }] : [];
  });
}
