import { isDeepStrictEqual } from 'node:util';
import type { ComparisonBundle } from '../bundle';
import { unresolvedSchemaFormat } from '../formats/registry';
import type { PayloadAnalyzer, PayloadFinding } from '../payload-analyzer';
import type { NativePayloadEdit } from '../payload-reconcile';
import { matchPayloadUses } from '../payload-uses';

export function pathsOverlap(left: string, right: string): boolean {
  return (
    left === right ||
    left.startsWith(right + '/') ||
    right.startsWith(left + '/')
  );
}

export function observePayloadChanges(
  baseline: Pick<ComparisonBundle, 'document' | 'references'>,
  revision: Pick<ComparisonBundle, 'document' | 'references'>,
  analyzer: PayloadAnalyzer,
  native: readonly NativePayloadEdit[],
) {
  const uses = matchPayloadUses(baseline.document, revision.document, {
    before: baseline.references,
    after: revision.references,
  });
  const unresolved = new Set<NativePayloadEdit>();
  const observations = uses.flatMap((use) => {
    const {
      before,
      after,
      operation,
      message,
      direction,
      beforeSchemaFormat,
      schemaFormat,
    } = use;
    const formatChanged = beforeSchemaFormat !== schemaFormat;
    if (!formatChanged && isDeepStrictEqual(before, after)) return [];
    const evidence = native.map((edit) => ({
      edit,
      paths: use.occurrences(edit.path),
      representationPath: use.representationPath(edit.path),
    }));
    if (!direction || (formatChanged && !analyzer.formatFor)) {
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
      : analyzer.analyze({ before, after, direction, schemaFormat });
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
      return {
        payloadPath: use.payloadPath,
        before: representationOnly ? use.beforePayload : before,
        after: representationOnly ? use.afterPayload : after,
        paths,
        representationOnly,
        operation,
        message,
        direction,
        verdict,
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
