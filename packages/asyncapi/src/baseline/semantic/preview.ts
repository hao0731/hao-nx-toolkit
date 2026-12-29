import { isDeepStrictEqual } from 'node:util';
import type { ComparisonBundle } from '../bundle';
import {
  effectiveSchemaFormat,
  unresolvedSchemaFormat,
  type SchemaFormats,
} from '../formats/registry';
import {
  builtinPayloadAnalyzer,
  type AnalyzerIdentity,
  type PayloadAnalyzer,
  type PayloadDirection,
  type PayloadFinding,
} from '../payload-analyzer';
import type { NativePayloadEdit } from '../payload-reconcile';
import { matchPayloadUses } from '../payload-uses';
import { mayHaveIdentifierReferences } from '../schema/identifier';

export function pathsOverlap(left: string, right: string): boolean {
  return (
    left === right ||
    left.startsWith(right + '/') ||
    right.startsWith(left + '/')
  );
}

export interface ChangeObservation {
  payloadPath: string;
  reportPath?: string;
  reply?: boolean;
  selectionListScopes?: { before: string[]; after: string[] };
  before: unknown;
  after: unknown;
  paths: string[];
  representationOnly: boolean;
  operation: string;
  message: string;
  direction?: PayloadDirection;
  verdict: PayloadFinding;
  analyzer?: AnalyzerIdentity;
  schemaFormats?: SchemaFormats;
  native: {
    edit: NativePayloadEdit;
    applicable: boolean;
    scopedPaths: string[];
  }[];
}

export function observePayloadChanges(
  baseline: Pick<ComparisonBundle, 'document' | 'references'>,
  revision: Pick<ComparisonBundle, 'document' | 'references'>,
  analyzer: PayloadAnalyzer,
  native: readonly NativePayloadEdit[],
  field: 'payload' | 'headers' = 'payload',
) {
  const uses = matchPayloadUses(
    baseline.document,
    revision.document,
    {
      before: baseline.references,
      after: revision.references,
    },
    field,
  );
  const unresolved = new Set<NativePayloadEdit>();
  let referenceDocumentsChanged: boolean | undefined;
  const observations = uses.flatMap<ChangeObservation>((use) => {
    const {
      before,
      after,
      operation,
      message,
      direction,
      reply,
      beforeSchemaFormat,
      schemaFormat,
    } = use;
    const formatChanged = beforeSchemaFormat !== schemaFormat;
    const originalSchemas =
      analyzer === builtinPayloadAnalyzer ? use.originalSchemas() : undefined;
    if (
      !formatChanged &&
      isDeepStrictEqual(before, after) &&
      (!originalSchemas ||
        isDeepStrictEqual(originalSchemas.before, originalSchemas.after))
    ) {
      // A change outside the expanded payload can change a reference's base.
      if (
        !direction ||
        !originalSchemas ||
        !effectiveSchemaFormat(schemaFormat).dialect ||
        !(referenceDocumentsChanged ??= !isDeepStrictEqual(
          baseline.references,
          revision.references,
        )) ||
        !mayHaveIdentifierReferences(undefined, undefined, originalSchemas)
      )
        return [];
    }
    const evidence = native.map((edit) => ({
      edit,
      paths: use.occurrences(edit.path, edit.action),
      representationPath: use.representationPath(edit.path),
    }));
    if (
      (!direction && field === 'payload') ||
      (formatChanged && !analyzer.formatFor)
    ) {
      for (const { edit, paths } of evidence) {
        if ([...paths.values()].some(Boolean)) unresolved.add(edit);
      }
      return [];
    }
    const schemaFormats = analyzer.formatFor && {
      before: analyzer.formatFor(beforeSchemaFormat),
      after: analyzer.formatFor(schemaFormat),
    };
    const unresolvedFormat =
      schemaFormats && unresolvedSchemaFormat(schemaFormats);
    const dialect = schemaFormats?.after.dialect;
    const identity = unresolvedFormat
      ? undefined
      : {
          name: analyzer.name,
          version: analyzer.version,
          ...(dialect === undefined ? {} : { dialect }),
        };
    const verdicts: PayloadFinding[] = unresolvedFormat
      ? [{ ...unresolvedFormat, result: 'unknown', path: '', coveredPaths: [] }]
      : direction
        ? analyzer.analyze({
            before:
              field === 'headers' ? (before ?? { type: 'object' }) : before,
            after: field === 'headers' ? (after ?? { type: 'object' }) : after,
            direction,
            schemaFormat,
            ...(originalSchemas && { originalSchemas }),
          })
        : [
            {
              result: 'unknown',
              path: '',
              coveredPaths: [],
              ruleId: 'message-headers-unresolved',
              reason:
                'The operation direction for this header schema could not be resolved.',
            },
          ];
    if (formatChanged && !unresolvedFormat) {
      verdicts.push({
        result: 'compatible',
        path: '',
        ruleId: 'payload-format-equivalent',
        reason: 'The declared media types use the same schema dialect.',
        coveredPaths: [],
      });
    }
    return verdicts.map((verdict) => {
      const representationOnly = verdict.ruleId === 'payload-format-equivalent';
      const paths = verdict.coveredPaths.length
        ? verdict.coveredPaths
        : [verdict.path];
      const reason =
        field === 'headers'
          ? verdict.reason.replace(/\bpayload\b/g, 'header schema')
          : verdict.reason;
      const parentAction = direction === 'send' ? 'receives' : 'sends';
      return {
        payloadPath: use.payloadPath,
        reply,
        ...((field === 'headers' || reply) && {
          reportPath: use.payloadPath + verdict.path,
        }),
        before: representationOnly ? use.beforePayload : before,
        after: representationOnly ? use.afterPayload : after,
        paths,
        representationOnly,
        operation,
        message,
        direction,
        verdict: {
          ...verdict,
          ruleId:
            field === 'headers'
              ? verdict.ruleId.replace(/^payload-/, 'message-headers-')
              : verdict.ruleId,
          reason:
            reply && direction
              ? `The parent operation ${parentAction} primary messages. ${reason}`
              : reason,
        },
        analyzer: identity,
        schemaFormats,
        native: evidence.flatMap(
          ({ edit, paths: relatives, representationPath }) => {
            const matches =
              representationPath !== undefined &&
              (representationOnly || unresolvedFormat)
                ? [[representationPath, true] as const]
                : representationOnly || representationPath !== undefined
                  ? []
                  : [...relatives].filter(([relative]) =>
                      paths.some((path) => pathsOverlap(path, relative)),
                    );
            return matches.length
              ? [
                  {
                    edit,
                    applicable: matches.some(([, scoped]) => scoped),
                    scopedPaths: matches
                      .filter(([, scoped]) => scoped)
                      .map(([path]) => path),
                  },
                ]
              : [];
          },
        ),
      };
    });
  });
  return { observations, unresolved };
}
