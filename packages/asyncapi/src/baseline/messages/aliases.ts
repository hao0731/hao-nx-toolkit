import type { NativePayloadEdit } from '../payload-reconcile';
import type { PayloadReferenceDocuments } from '../payload-references';
import { pointer, pointerSegment } from '../pointer';
import type { ChangeObservation } from '../semantic/preview';
import { messageAttributePaths } from './annotations';
import { matchUniqueMessageIdentities } from './identity';
import { record, type ResolvedOperation } from './uses';

const parserId = 'x-parser-unique-object-id';
const parserName = 'x-parser-message-name';

function hasUniqueSelection(
  use: ResolvedOperation,
  name: string,
  component: string,
) {
  const selected =
    use.selection?.flatMap(({ names }) => names) ??
    use.messages.map(([message]) => message);
  const aliases = selected.filter(
    (alias) => use.messageIdentities.get(alias) === component,
  );
  return aliases.length === 1 && aliases[0] === name;
}

function isMovedAlias(
  matches: ReadonlyMap<string, string>,
  oldName: string,
  newName: string,
) {
  return oldName !== newName && matches.get(newName) === oldName;
}

function generatedAliasEvidence(
  references: PayloadReferenceDocuments,
  native: readonly NativePayloadEdit[],
  explains: (oldName: string, newName: string, component: string) => boolean,
): ChangeObservation['native'] {
  const evidence: ChangeObservation['native'] = [];
  for (const edit of native) {
    const match =
      /^\/components\/messages\/([^/]+)\/x-parser-unique-object-id$/.exec(
        edit.path,
      );
    if (
      !match ||
      edit.action !== 'edit' ||
      edit.type !== 'unclassified' ||
      edit.override !== undefined ||
      typeof edit.before !== 'string' ||
      typeof edit.after !== 'string'
    )
      continue;
    const key = pointerSegment(match[1]);
    const oldComponent = record(
      record(record(references.before.components)?.messages)?.[key],
    );
    const newComponent = record(
      record(record(references.after.components)?.messages)?.[key],
    );
    if (
      !oldComponent ||
      !newComponent ||
      Object.hasOwn(oldComponent, parserId) ||
      Object.hasOwn(newComponent, parserId)
    )
      continue;
    // The parser assigns a referenced message the key of its first channel
    // occurrence, so match both generated values to their source aliases.
    if (
      explains(edit.before, edit.after, '/components/messages' + pointer(key))
    ) {
      evidence.push({ edit, applicable: true, scopedPaths: [] });
    }
  }
  return evidence;
}

export function parserAliasEvidence(
  references: PayloadReferenceDocuments,
  before: ResolvedOperation,
  after: ResolvedOperation,
  native: readonly NativePayloadEdit[],
): ChangeObservation['native'] {
  const channelAliases = matchUniqueMessageIdentities(
    before.messageIdentities,
    after.messageIdentities,
  );
  return generatedAliasEvidence(
    references,
    native,
    (oldName, newName, component) =>
      // Unique channel aliases are handled with the other channel evidence.
      !isMovedAlias(channelAliases, oldName, newName) &&
      hasUniqueSelection(before, oldName, component) &&
      hasUniqueSelection(after, newName, component),
  );
}

function atPath(document: PayloadReferenceDocuments['before'], path: string) {
  return path
    .slice(1)
    .split('/')
    .map(pointerSegment)
    .reduce<unknown>(
      (parent, key) =>
        parent && typeof parent === 'object' && Object.hasOwn(parent, key)
          ? (parent as Record<string, unknown>)[key]
          : undefined,
      document,
    );
}

export function permutedAliasEvidence(
  references: PayloadReferenceDocuments,
  before: ResolvedOperation,
  after: ResolvedOperation,
  operation: string,
  reply: boolean,
  native: readonly NativePayloadEdit[],
): ChangeObservation['native'] {
  function componentOrigins(
    document: PayloadReferenceDocuments['before'],
    use: ResolvedOperation,
  ) {
    const origins = new Map<string, string>();
    for (const [name, identity] of use.messageIdentities) {
      if (!identity.startsWith('/components/messages/')) continue;
      for (const path of messageAttributePaths(
        document,
        use,
        operation,
        name,
        '',
        reply,
      ))
        origins.set(path, identity);
    }
    return origins;
  }

  // The native diff exposes the full channel even when the operation selects
  // just one member. Prove alias movement from the channel references.
  const channelAliases = matchUniqueMessageIdentities(
    before.messageIdentities,
    after.messageIdentities,
  );
  const retainedComponents = new Set(
    [...channelAliases.keys()].map((name) => after.messageIdentities.get(name)),
  );
  const oldOrigins = componentOrigins(references.before, before);
  const newOrigins = componentOrigins(references.after, after);
  const permutations = [...oldOrigins].flatMap(([path, previous]) => {
    const current = newOrigins.get(path);
    return current !== undefined &&
      previous !== current &&
      (retainedComponents.has(previous) || retainedComponents.has(current))
      ? [{ path, previous, current }]
      : [];
  });
  const positions: ChangeObservation['native'] = native.flatMap((edit) => {
    if (edit.override !== undefined) return [];
    const [origins, otherOrigins, otherDocument] =
      edit.action === 'add'
        ? [newOrigins, oldOrigins, references.before]
        : [oldOrigins, newOrigins, references.after];
    if (
      edit.action !== 'edit' &&
      retainedComponents.has(origins.get(edit.path)) &&
      !otherOrigins.has(edit.path) &&
      atPath(otherDocument, edit.path) === undefined
    ) {
      // A proven identity moved to a different alias. The membership edit
      // changes the representation of the channel, even if the use changes.
      return [{ edit, applicable: true, scopedPaths: [] }];
    }
    const position = permutations.find(({ path }) =>
      edit.path.startsWith(path + '/'),
    );
    if (!position) return [];
    const { path, previous, current } = position;
    if (edit.path === path + '/' + parserName) {
      const authored = [
        [references.before, previous],
        [references.after, current],
      ] as const;
      if (
        authored.some(([document, component]) =>
          [path, component].some((source) =>
            Object.hasOwn(record(atPath(document, source)) ?? {}, parserName),
          ),
        )
      )
        return [];
    }
    // This position compares different definitions. Their component paths
    // still retain real membership and constraint changes.
    return [{ edit, applicable: true, scopedPaths: [] }];
  });
  return [
    ...positions,
    ...generatedAliasEvidence(
      references,
      native,
      (oldName, newName, component) =>
        after.messageIdentities.get(newName) === component &&
        isMovedAlias(channelAliases, oldName, newName),
    ),
  ];
}
