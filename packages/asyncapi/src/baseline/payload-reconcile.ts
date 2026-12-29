import { isDeepStrictEqual } from 'node:util';
import {
  builtinPayloadAnalyzer,
  type AnalyzerIdentity,
  type PayloadAnalyzer,
  type PayloadCompatibility,
  type PayloadDirection,
} from './payload-analyzer';
import type { SchemaFormats } from './formats/registry';
import type { PayloadReferenceDocuments } from './payload-references';
import { observePayloadChanges } from './semantic/preview';
import { pointer } from './pointer';
import {
  schemaOverrideCoverage,
  schemaRemainder,
  selectionRemainder,
  valueAt,
  within,
} from './remainder';
import {
  counterexampleEvidence,
  type CounterexampleEvidence,
} from './witness/counterexample';
import { indexDocumentSchemas, isSchemaIdPath } from './payload-uses';

export interface NativePayloadEdit {
  path: string;
  type: 'breaking' | 'non-breaking' | 'unclassified';
  action: 'add' | 'remove' | 'edit';
  before?: unknown;
  after?: unknown;
  isArrayIndex?: boolean;
  override?: NativePayloadEdit['type'];
}

export interface EffectiveEdit extends CounterexampleEvidence {
  classification: NativePayloadEdit['type'];
  classificationSource: 'native' | 'override' | 'payload-analyzer';
  native?: NativePayloadEdit;
  path?: string;
  reportPath?: string;
  nativeEdits?: NativePayloadEdit[];
  semanticResult?: PayloadCompatibility;
  analyzer?: AnalyzerIdentity;
  schemaFormats?: SchemaFormats;
  operation?: string;
  messageName?: string;
  direction?: PayloadDirection;
  schemaPath?: string;
  ruleId?: string;
  reason?: string;
}

export function nativeDecision(native: NativePayloadEdit): EffectiveEdit {
  return {
    classification: native.override ?? native.type,
    classificationSource: native.override === undefined ? 'native' : 'override',
    native,
  };
}

type Document = Record<string, unknown>;

function representative(
  edits: NativePayloadEdit[],
): NativePayloadEdit | undefined {
  return (
    edits.find(({ path }) => path.startsWith('/channels/')) ??
    edits.find(({ path }) => path.startsWith('/operations/')) ??
    edits[0]
  );
}

const anonymousSchemaId = /^<anonymous-schema-[1-9]\d*>$/;

function isSchemaIdRenumbering(edit: NativePayloadEdit) {
  return (
    edit.override === undefined &&
    edit.type === 'unclassified' &&
    edit.action === 'edit' &&
    typeof edit.before === 'string' &&
    typeof edit.after === 'string' &&
    anonymousSchemaId.test(edit.before) &&
    anonymousSchemaId.test(edit.after)
  );
}

function changesCovered(
  before: unknown,
  after: unknown,
  path: string,
  scopes: readonly string[],
): boolean {
  if (scopes.some((scope) => within(path, scope))) return true;
  if (isDeepStrictEqual(before, after)) return true;
  if (
    !scopes.some((scope) => within(scope, path)) ||
    !before ||
    typeof before !== 'object' ||
    !after ||
    typeof after !== 'object' ||
    Array.isArray(before) !== Array.isArray(after)
  ) {
    return false;
  }
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].every(
    (key) =>
      changesCovered(
        (before as Document)[key],
        (after as Document)[key],
        path + pointer(key),
        scopes,
      ),
  );
}

export function reconcilePayloadEdits(
  before: Document,
  after: Document,
  edits: NativePayloadEdit[],
  analyzer: PayloadAnalyzer,
  references: PayloadReferenceDocuments,
  { observations, unresolved } = observePayloadChanges(
    { document: before, references: references.before },
    { document: after, references: references.after },
    analyzer,
    edits,
  ),
): EffectiveEdit[] {
  const results: EffectiveEdit[] = [];
  const consumed = new Set<NativePayloadEdit>();
  const priorSchemas = indexDocumentSchemas(before);
  const currentSchemas = indexDocumentSchemas(after);
  const renumberings = new Set(
    edits.filter(
      (edit) =>
        isSchemaIdRenumbering(edit) &&
        isSchemaIdPath(edit.path, before, priorSchemas) &&
        isSchemaIdPath(edit.path, after, currentSchemas),
    ),
  );
  for (const observation of observations) {
    const {
      reportPath,
      operation,
      message,
      direction,
      verdict,
      payloadPath,
      paths,
    } = observation;
    // Preserve each legacy native path for parser metadata on reply schemas.
    const native = observation.reply
      ? observation.native.filter(({ edit }) => !renumberings.has(edit))
      : observation.native;
    if (verdict.result === 'compatible' && !native.length) continue;
    const nativeEdits = native.map(({ edit }) => edit);
    const overrides = native.filter(
      ({ applicable, edit }) => applicable && edit.override !== undefined,
    );
    const override = overrides[0]?.edit;
    const schemaCoverage =
      override &&
      analyzer === builtinPayloadAnalyzer &&
      verdict.result !== 'compatible' &&
      /^(payload|message-headers|kafka-key)-/.test(verdict.ruleId)
        ? schemaOverrideCoverage(observation, overrides, references)
        : undefined;
    const scopes =
      schemaCoverage?.scopes ??
      overrides.flatMap(({ scopedPaths }) => scopedPaths);
    const scopesForSide = (side: 'before' | 'after') =>
      overrides.flatMap(({ edit, scopedPaths }) => {
        // Adding or removing the whole list changes selection of existing
        // channel members. Independent member changes need their own coverage.
        if (edit.path === reportPath && observation.selectionListScopes)
          return observation.selectionListScopes[side];
        return edit.action === (side === 'before' ? 'add' : 'remove')
          ? []
          : scopedPaths;
      });
    const beforeScopes = scopesForSide('before');
    const afterScopes = scopesForSide('after');
    const [sourceScopes, targetScopes] =
      direction === 'send'
        ? [afterScopes, beforeScopes]
        : [beforeScopes, afterScopes];
    const hasListOverride =
      observation.selectionListScopes !== undefined &&
      overrides.some(({ edit }) => edit.path === reportPath);
    const remainder = override
      ? (selectionRemainder(
          observation,
          sourceScopes,
          targetScopes,
          hasListOverride,
        ) ??
        (analyzer === builtinPayloadAnalyzer
          ? (schemaRemainder(observation, sourceScopes, targetScopes) ??
            schemaCoverage?.replacement)
          : undefined))
      : undefined;
    // Opposite-side membership edits can share a slot with an uncovered
    // source alternative. Check for independent incompatibility first.
    const fullyOverridden =
      override !== undefined &&
      remainder?.result !== 'incompatible' &&
      remainder?.result !== 'unknown' &&
      paths.every((path) =>
        changesCovered(
          valueAt(observation.before, path),
          valueAt(observation.after, path),
          path,
          scopes,
        ),
      );
    const singleOverrideDecision =
      fullyOverridden &&
      overrides.every(({ edit }) => edit.override === override?.override);
    const context = {
      nativeEdits,
      reportPath,
      analyzer: observation.analyzer,
      ...(observation.schemaFormats && {
        schemaFormats: observation.schemaFormats,
      }),
      operation,
      messageName: message,
      direction,
      ruleId: verdict.ruleId,
      semanticResult: verdict.result,
    };
    for (const edit of nativeEdits) {
      if (
        edit.override === undefined ||
        overrides.some((rule) => rule.edit === edit)
      ) {
        consumed.add(edit);
      }
    }
    if (override) {
      const localOverrides = singleOverrideDecision
        ? overrides.slice(0, 1)
        : overrides;
      for (const { edit, scopedPaths } of localOverrides) {
        for (const schemaPath of singleOverrideDecision
          ? [verdict.path]
          : scopedPaths) {
          results.push({
            ...context,
            ...nativeDecision(edit),
            schemaPath,
            reason: `Explicit override classified this edit as ${edit.override}. ${verdict.reason}`,
          });
        }
      }
    }
    if (fullyOverridden) continue;

    const semanticResult =
      remainder?.result ??
      (override && verdict.result === 'incompatible'
        ? 'unknown'
        : verdict.result);
    const proofReason =
      remainder?.reason ??
      (override && verdict.result === 'incompatible'
        ? 'Part of this constraint changed outside the explicitly overridden paths. Its independent compatibility could not be established.'
        : verdict.reason);
    const reason =
      verdict.ruleId.startsWith('kafka-key-') && proofReason !== verdict.reason
        ? `${verdict.reason} ${proofReason}`
        : proofReason;
    // A list override only covers existing members selected by the list.
    function evidenceCovered(
      action: NativePayloadEdit['action'],
      path: string,
    ) {
      if (!hasListOverride) return scopes.some((scope) => within(path, scope));
      return (
        (action === 'add' ||
          beforeScopes.some((scope) => within(path, scope))) &&
        (action === 'remove' ||
          afterScopes.some((scope) => within(path, scope)))
      );
    }
    const applicable = native
      .filter(
        ({ scopedPaths, edit }) =>
          edit.override === undefined &&
          scopedPaths.some((path) => !evidenceCovered(edit.action, path)),
      )
      .map(({ edit }) => edit);
    const breaking =
      observation.representationOnly && remainder?.result !== 'unknown'
        ? undefined
        : applicable.find(({ type }) => type === 'breaking');
    const winner = breaking ?? representative(applicable);
    const conflicting =
      breaking !== undefined && semanticResult === 'compatible';
    const classification = conflicting
      ? 'unclassified'
      : breaking || semanticResult === 'incompatible'
        ? 'breaking'
        : semanticResult === 'compatible'
          ? 'non-breaking'
          : 'unclassified';
    results.push({
      ...context,
      semanticResult,
      classification,
      classificationSource:
        breaking && !conflicting ? 'native' : 'payload-analyzer',
      native: winner,
      ...(winner === undefined ? { path: payloadPath + verdict.path } : {}),
      schemaPath: verdict.path,
      ...(remainder?.evidence ??
        (/^(payload|message-headers)-/.test(verdict.ruleId) &&
        classification !== 'non-breaking'
          ? counterexampleEvidence(
              observation.before,
              observation.after,
              direction,
              {
                ...verdict,
                result: semanticResult,
              },
            )
          : {})),
      reason: conflicting
        ? `Native classified this change as breaking, but semantic analysis proved it compatible. ${reason}`
        : reason,
    });
  }
  return [
    ...edits.flatMap<EffectiveEdit>((edit) => {
      if (consumed.has(edit) && !unresolved.has(edit)) return [];
      if (renumberings.has(edit)) {
        return [
          {
            classification: 'non-breaking',
            classificationSource: 'payload-analyzer',
            native: edit,
            analyzer: { name: analyzer.name, version: analyzer.version },
            ruleId: 'parser-schema-id-renumbered',
            reason: 'The parser renumbered an anonymous schema ID.',
          },
        ];
      }
      return [nativeDecision(edit)];
    }),
    ...results,
  ];
}
