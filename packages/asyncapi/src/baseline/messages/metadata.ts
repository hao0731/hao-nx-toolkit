import { MIMEType } from 'node:util';
import type { ComparisonBundle } from '../bundle';
import type { NativePayloadEdit } from '../payload-reconcile';
import { localPointer } from '../payload-references';
import { pointer, pointerSegment } from '../pointer';
import type { ChangeObservation } from '../semantic/preview';
import { schemaValuesEqual } from '../schema/equality';
import { messageAttributePaths } from './annotations';
import {
  operationReplies,
  record,
  resolveSchema,
  type ResolvedOperation,
} from './uses';

type Document = Record<string, unknown>;

function mediaType(value: unknown) {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = new MIMEType(value);
    return JSON.stringify([
      parsed.essence,
      [...parsed.params.entries()].sort(),
    ]);
  } catch {
    return undefined;
  }
}

function selectedMessages(use: ResolvedOperation) {
  const selected = use.selection?.flatMap(({ names }) =>
    names.length === 1 ? names : [],
  );
  return use.messages.filter(
    (entry): entry is readonly [string, Document] =>
      entry[1] !== undefined &&
      (selected === undefined || selected.includes(entry[0])),
  );
}

function aliasOf(
  document: Document,
  path: string,
  value: Document,
  key: string,
) {
  const segments = path.slice(1).split('/').map(pointerSegment);
  if (segments.pop() !== key) return false;
  return (
    segments.reduce<unknown>(
      (parent, segment) =>
        record(parent)?.[segment] ??
        (Array.isArray(parent) ? parent[Number(segment)] : undefined),
      document,
    ) === value
  );
}

type AttributeChange = {
  suffix: string;
  before: unknown;
  after: unknown;
  alsoMatch?: string[];
  representationOnly: boolean;
  verdict: Pick<ChangeObservation['verdict'], 'result' | 'ruleId' | 'reason'>;
};

function contentTypeChange(
  baseline: Document,
  revision: Document,
  before: Document,
  after: Document,
  name: string,
): AttributeChange | undefined {
  const oldValue = before.contentType ?? baseline.defaultContentType;
  const newValue = after.contentType ?? revision.defaultContentType;
  if (oldValue === newValue && before.contentType === after.contentType)
    return undefined;
  const oldMediaType = mediaType(oldValue);
  const newMediaType = mediaType(newValue);
  const equivalent =
    oldValue === newValue ||
    (oldMediaType !== undefined && oldMediaType === newMediaType);
  return {
    suffix: '/contentType',
    before: oldValue,
    after: newValue,
    representationOnly: equivalent,
    verdict: {
      result: equivalent
        ? 'compatible'
        : oldMediaType && newMediaType
          ? 'incompatible'
          : 'unknown',
      ruleId: 'message-content-type-changed',
      reason: equivalent
        ? `Message "${name}" retains the effective content type "${String(newValue)}".`
        : `Message "${name}" changed its effective content type from "${oldValue ?? 'absent'}" to "${newValue ?? 'absent'}".`,
    },
  };
}

function runtimeLocation(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const match = /^\$message\.(header|payload)(#\/.*)$/.exec(value);
  if (!match) return undefined;
  const path = localPointer(match[2]);
  if (!path) return undefined;
  return { field: match[1] === 'header' ? 'headers' : 'payload', path };
}

function requiredLocation(
  document: Document,
  message: Document,
  location: ReturnType<typeof runtimeLocation>,
) {
  if (!location) return false;
  let schema = record(resolveSchema(document, message[location.field]));
  for (const part of location.path) {
    if (
      schema?.type !== 'object' ||
      !Array.isArray(schema.required) ||
      !schema.required.includes(part)
    )
      return false;
    schema = record(resolveSchema(document, record(schema.properties)?.[part]));
  }
  return schema !== undefined;
}

function correlationLocationChange(
  baseline: Document,
  revision: Document,
  before: Document,
  after: Document,
  name: string,
  oldValue: unknown,
  newValue: unknown,
): AttributeChange | undefined {
  if (oldValue === newValue) return undefined;
  const oldLocation = runtimeLocation(oldValue);
  const newLocation = runtimeLocation(newValue);
  const equivalent =
    oldLocation !== undefined && schemaValuesEqual(oldLocation, newLocation);
  const result =
    equivalent || oldValue === undefined
      ? 'compatible'
      : newValue === undefined ||
          (requiredLocation(baseline, before, oldLocation) &&
            requiredLocation(revision, after, newLocation))
        ? 'incompatible'
        : 'unknown';
  return {
    suffix: '/correlationId/location',
    before: oldValue,
    after: newValue,
    alsoMatch:
      oldValue === undefined || newValue === undefined
        ? ['/correlationId']
        : [],
    representationOnly: equivalent,
    verdict: {
      result,
      ruleId: 'message-correlation-location-changed',
      reason:
        `Message "${name}" changed its correlation ID location from "${oldValue ?? 'absent'}" to "${newValue ?? 'absent'}".` +
        (result === 'unknown'
          ? ' The contract could not establish both lookup paths as required fields.'
          : ''),
    },
  };
}

function correlationChanges(
  baseline: Document,
  revision: Document,
  before: Document,
  after: Document,
  name: string,
): AttributeChange[] {
  const oldCorrelation = record(resolveSchema(baseline, before.correlationId));
  const newCorrelation = record(resolveSchema(revision, after.correlationId));
  const lookup = correlationLocationChange(
    baseline,
    revision,
    before,
    after,
    name,
    oldCorrelation?.location,
    newCorrelation?.location,
  );
  const changes = lookup ? [lookup] : [];
  if (
    oldCorrelation &&
    newCorrelation &&
    oldCorrelation.description !== newCorrelation.description
  ) {
    changes.push({
      suffix: '/correlationId/description',
      before: oldCorrelation.description,
      after: newCorrelation.description,
      representationOnly: true,
      verdict: {
        result: 'compatible',
        ruleId: 'message-correlation-description-changed',
        reason: `The correlation ID description for message "${name}" is documentation.`,
      },
    });
  }
  return changes;
}

function aliasedAttribute(
  document: Document,
  editPath: string,
  message: Document,
  suffix: string,
) {
  const [attribute, member] = suffix.slice(1).split('/');
  const container =
    member === undefined
      ? message
      : record(resolveSchema(document, message[attribute]));
  return (
    container !== undefined &&
    aliasOf(document, editPath, container, member ?? attribute)
  );
}

export function observeMetadataChanges(
  baseline: ComparisonBundle,
  revision: ComparisonBundle,
  previous: ReadonlyMap<string, ResolvedOperation>,
  current: ReadonlyMap<string, ResolvedOperation>,
  native: readonly NativePayloadEdit[],
  reply: boolean,
): ChangeObservation[] {
  const results: ChangeObservation[] = [];
  for (const [operation, after] of current) {
    const before = previous.get(operation);
    if (
      !before ||
      before.selectedChannels.length !== 1 ||
      after.selectedChannels.length !== 1
    )
      continue;
    const priorMessages = selectedMessages(before);
    for (const [name, message] of selectedMessages(after)) {
      const identity = after.messageIdentities.get(name);
      const matches = priorMessages.filter(
        ([oldName]) => before.messageIdentities.get(oldName) === identity,
      );
      const prior =
        priorMessages.find(
          ([oldName]) =>
            name === oldName &&
            before.selectedChannels[0] === after.selectedChannels[0],
        ) ?? (matches.length === 1 ? matches[0] : undefined);
      if (!prior) continue;
      const [oldName, oldMessage] = prior;
      const primary = '/channels' + pointer(after.selectedChannels[0]);
      const messagePath =
        (reply
          ? '/operations' + pointer(operation) + '/reply/channel'
          : primary) +
        '/messages' +
        pointer(name);
      const changes = [
        contentTypeChange(
          baseline.document,
          revision.document,
          oldMessage,
          message,
          name,
        ),
        ...correlationChanges(
          baseline.document,
          revision.document,
          oldMessage,
          message,
          name,
        ),
      ];
      for (const change of changes) {
        if (!change) continue;
        const { suffix, alsoMatch = [], verdict, ...values } = change;
        const suffixes = [suffix, ...alsoMatch];
        const aliases = new Set(
          suffixes.flatMap((attribute) => [
            ...messageAttributePaths(
              baseline.references,
              before,
              operation,
              oldName,
              attribute,
              reply,
            ),
            ...messageAttributePaths(
              revision.references,
              after,
              operation,
              name,
              attribute,
              reply,
            ),
          ]),
        );
        if (
          suffix === '/contentType' &&
          (oldMessage.contentType === undefined ||
            message.contentType === undefined)
        ) {
          aliases.add('/defaultContentType');
        }
        const path = messagePath + suffix;
        results.push({
          ...values,
          operation,
          message: name,
          direction:
            before.direction === after.direction ? after.direction : undefined,
          payloadPath: path,
          reportPath: path,
          paths: [''],
          verdict: { ...verdict, path: '', coveredPaths: [''] },
          native: native.flatMap((edit) => {
            const applicable = aliases.has(edit.path);
            const mirrored =
              !applicable &&
              suffixes.some(
                (attribute) =>
                  aliasedAttribute(
                    baseline.document,
                    edit.path,
                    oldMessage,
                    attribute,
                  ) &&
                  aliasedAttribute(
                    revision.document,
                    edit.path,
                    message,
                    attribute,
                  ),
              );
            return applicable || mirrored
              ? [{ edit, applicable, scopedPaths: applicable ? [''] : [] }]
              : [];
          }),
        });
      }
    }
  }
  return results;
}

export function observeUnusedDefaultChange(
  baseline: ComparisonBundle,
  revision: ComparisonBundle,
  previous: readonly [
    ReadonlyMap<string, ResolvedOperation>,
    ReadonlyMap<string, ResolvedOperation>,
  ],
  current: typeof previous,
  native: readonly NativePayloadEdit[],
): ChangeObservation[] {
  const path = '/defaultContentType';
  const edits = native.filter((edit) => edit.path === path);
  if (!edits.length) return [];
  const revisions = [
    [baseline.document, ...previous],
    [revision.document, ...current],
  ] as const;
  const allPinned = revisions.every(
    ([document, operations, replies]) =>
      operations.size ===
        Object.keys(record(document.operations) ?? {}).length &&
      replies.size === operationReplies(document).size &&
      [...operations.values(), ...replies.values()].every((use) => {
        const definitions = new Map(use.messages);
        const selected = use.selection?.map(({ names }) =>
          names.length === 1 ? names[0] : undefined,
        ) ?? [...definitions.keys()];
        return (
          use.selectedChannels.length === 1 &&
          selected.every(
            (name) =>
              name !== undefined &&
              typeof definitions.get(name)?.contentType === 'string',
          )
        );
      }),
  );
  return allPinned
    ? [
        {
          operation: '',
          message: '',
          payloadPath: path,
          reportPath: path,
          before: baseline.document.defaultContentType,
          after: revision.document.defaultContentType,
          paths: [''],
          representationOnly: true,
          verdict: {
            result: 'compatible',
            path: '',
            coveredPaths: [''],
            ruleId: 'unused-default-content-type-changed',
            reason:
              'The document default content type does not affect any selected message.',
          },
          native: edits.map((edit) => ({
            edit,
            applicable: true,
            scopedPaths: [''],
          })),
        },
      ]
    : [];
}
