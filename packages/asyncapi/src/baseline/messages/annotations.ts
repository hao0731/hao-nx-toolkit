import type { ComparisonBundle } from '../bundle';
import type { NativePayloadEdit } from '../payload-reconcile';
import { referencePaths } from '../payload-references';
import { pointer } from '../pointer';
import { schemaValuesEqual } from '../schema/equality';
import type { ChangeObservation } from '../semantic/preview';
import type { ResolvedOperation } from './uses';

function selectedMessages(use: ResolvedOperation) {
  const definitions = new Map(use.messages);
  const selected = use.selection?.flatMap(({ names }) =>
    names.length === 1 ? names : [],
  ) ?? [...definitions.keys()];
  return new Map(
    selected.map((name) => [
      use.messageIdentities.get(name),
      { name, definition: definitions.get(name) },
    ]),
  );
}

export function messageAttributePaths(
  references: ComparisonBundle['references'],
  use: ResolvedOperation,
  operation: string,
  name: string,
  suffix: string,
  reply = false,
) {
  const channel = use.selectedChannels[0];
  const root = ['operations', operation, ...(reply ? ['reply'] : [])];
  const origins = [
    ['channels', channel, 'messages', name],
    [...root, 'channel', 'messages', name],
    ...(use.selection ?? [])
      .filter(({ names }) => names.length === 1 && names[0] === name)
      .map(({ index }) => [...root, 'messages', index]),
  ];
  return new Set(
    origins.flatMap((origin) => referencePaths(references, origin, suffix)),
  );
}

export function messageAnnotations(
  baseline: ComparisonBundle,
  revision: ComparisonBundle,
  operation: string,
  before: ResolvedOperation,
  after: ResolvedOperation,
  native: readonly NativePayloadEdit[],
): ChangeObservation[] {
  if (
    before.selectedChannels.length !== 1 ||
    after.selectedChannels.length !== 1
  )
    return [];
  const previous = selectedMessages(before);
  const results: ChangeObservation[] = [];
  for (const [identity, { name, definition }] of selectedMessages(after)) {
    const prior = previous.get(identity);
    if (!prior?.definition || !definition) continue;
    for (const annotation of ['description', 'summary']) {
      const oldValue = prior.definition[annotation];
      const newValue = definition[annotation];
      if (schemaValuesEqual(oldValue, newValue)) continue;
      const oldPaths = messageAttributePaths(
        baseline.references,
        before,
        operation,
        prior.name,
        pointer(annotation),
      );
      const newPaths = messageAttributePaths(
        revision.references,
        after,
        operation,
        name,
        pointer(annotation),
      );
      const path =
        '/channels' +
        pointer(after.selectedChannels[0]) +
        '/messages' +
        pointer(name) +
        pointer(annotation);
      results.push({
        operation,
        message: name,
        direction:
          before.direction === after.direction ? after.direction : undefined,
        payloadPath: path,
        reportPath: path,
        before: oldValue,
        after: newValue,
        paths: [''],
        representationOnly: false,
        verdict: {
          result: 'compatible',
          path: '',
          coveredPaths: [''],
          ruleId: 'message-annotation-changed',
          reason: `The message ${annotation} is documentation.`,
        },
        native: native
          .filter((edit) => oldPaths.has(edit.path) && newPaths.has(edit.path))
          .map((edit) => ({ edit, applicable: true, scopedPaths: [''] })),
      });
    }
  }
  return results;
}
