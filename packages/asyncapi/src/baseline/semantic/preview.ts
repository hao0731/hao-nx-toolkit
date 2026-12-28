import { isDeepStrictEqual } from 'node:util';
import type { ComparisonBundle } from '../bundle';
import type { PayloadAnalyzer } from '../payload-analyzer';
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
    const { before, after, operation, message, direction, schemaFormat } = use;
    if (isDeepStrictEqual(before, after)) return [];
    const evidence = native.map((edit) => ({
      edit,
      paths: use.occurrences(edit.path),
    }));
    if (!direction) {
      for (const { edit, paths } of evidence) {
        if ([...paths.values()].some(Boolean)) unresolved.add(edit);
      }
      return [];
    }
    return analyzer
      .analyze({ before, after, direction, schemaFormat })
      .map((verdict) => {
        const paths = verdict.coveredPaths.length
          ? verdict.coveredPaths
          : [verdict.path];
        return {
          payloadPath: use.payloadPath,
          before,
          after,
          paths,
          operation,
          message,
          direction,
          verdict,
          native: evidence.flatMap(({ edit, paths: relatives }) => {
            const matches = [...relatives].filter(([relative]) =>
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
          }),
        };
      });
  });
  return { observations, unresolved };
}
