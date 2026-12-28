import type { NativePayloadEdit } from '../payload-reconcile';
import type { PayloadReferenceDocuments } from '../payload-references';
import { pointer, pointerSegment } from '../pointer';
import type { ChangeObservation } from '../semantic/preview';
import { record, type ResolvedOperation } from './uses';

const parserId = 'x-parser-unique-object-id';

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
