import type { NativePayloadEdit } from '../payload-reconcile';
import type { PayloadReferenceDocuments } from '../payload-references';
import { pointer, pointerSegment } from '../pointer';
import type { ChangeObservation } from '../semantic/preview';
import { messageAttributePaths } from './annotations';
import { matchedMessages } from './identity';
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

export function parserAliasEvidence(
  references: PayloadReferenceDocuments,
  before: ResolvedOperation,
  after: ResolvedOperation,
  native: readonly NativePayloadEdit[],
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
    // occurrence. Match both generated values to the selected source aliases.
    const component = '/components/messages' + pointer(key);
    if (
      hasUniqueSelection(before, edit.before, component) &&
      hasUniqueSelection(after, edit.after, component)
    ) {
      evidence.push({ edit, applicable: true, scopedPaths: [] });
    }
  }
  return evidence;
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
  for (const { name, oldName } of matchedMessages(before, after)) {
    const identity = after.messageIdentities.get(name);
    if (
      !identity?.startsWith('/components/messages/') ||
      before.messageIdentities.get(oldName) !== identity
    )
      continue;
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
  return native.flatMap((edit) => {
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
}
