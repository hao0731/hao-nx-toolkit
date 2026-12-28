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

function inAliasRotation(
  matches: ReadonlyMap<string, string>,
  oldName: string,
  newName: string,
) {
  if (oldName === newName || matches.get(newName) !== oldName) return false;
  // The matches are one-to-one, so following the old aliases either closes
  // this cycle or reaches an alias that has no unique match.
  let alias: string | undefined = oldName;
  while (alias !== undefined && alias !== newName) alias = matches.get(alias);
  return alias === newName;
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
      // Closed rotations are handled with the other channel alias evidence.
      !inAliasRotation(channelAliases, oldName, newName) &&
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
  const oldOrigins = new Map<string, string>();
  const newOrigins = new Map<string, string>();
  // The native diff exposes the full channel even for an operation that
  // selects just one message. Prove both identities at each reused alias
  // using the channel, without widening the operation's semantic selection.
  const channelAliases = matchUniqueMessageIdentities(
    before.messageIdentities,
    after.messageIdentities,
  );
  for (const [name, oldName] of channelAliases) {
    const identity = after.messageIdentities.get(name);
    if (!identity?.startsWith('/components/messages/')) continue;
    for (const path of messageAttributePaths(
      references.before,
      before,
      operation,
      oldName,
      '',
      reply,
    ))
      oldOrigins.set(path, identity);
    for (const path of messageAttributePaths(
      references.after,
      after,
      operation,
      name,
      '',
      reply,
    ))
      newOrigins.set(path, identity);
  }
  const permutations = [...oldOrigins].flatMap(([path, previous]) => {
    const current = newOrigins.get(path);
    return current !== undefined && previous !== current
      ? [{ path, previous, current }]
      : [];
  });
  const positions: ChangeObservation['native'] = native.flatMap((edit) => {
    if (edit.override !== undefined) return [];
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
    // The native path compares two distinct definitions. The unchanged
    // component paths still retain any native edits to either definition.
    return [{ edit, applicable: true, scopedPaths: [] }];
  });
  return [
    ...positions,
    ...generatedAliasEvidence(
      references,
      native,
      (oldName, newName, component) =>
        after.messageIdentities.get(newName) === component &&
        inAliasRotation(channelAliases, oldName, newName),
    ),
  ];
}
