import type {
  PayloadAnalyzer,
  PayloadDirection,
  PayloadFinding,
} from './payload-analyzer';
import {
  indexDocumentSchemas,
  indexPayloadSchemas,
  isSchemaIdPath,
  matchPayloadUses,
  pathsRelativeTo,
} from './payload-uses';

export interface NativePayloadEdit {
  path: string;
  type: 'breaking' | 'non-breaking' | 'unclassified';
  action: 'add' | 'remove' | 'edit';
  before?: unknown;
  after?: unknown;
  isArrayIndex?: boolean;
  override?: NativePayloadEdit['type'];
}

export interface EffectiveEdit {
  classification: NativePayloadEdit['type'];
  classificationSource: 'native' | 'override' | 'payload-analyzer';
  native: NativePayloadEdit;
  nativeEdits?: NativePayloadEdit[];
  analyzer?: { name: string; version: string };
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

const within = (path: string, parent: string) =>
  path === parent || path.startsWith(parent + '/');

function covers(finding: PayloadFinding, path: string) {
  return finding.coveredPaths.some((covered) => within(path, covered));
}

function representative(
  edits: NativePayloadEdit[],
): NativePayloadEdit | undefined {
  return (
    edits.find(({ path }) => path.startsWith('/channels/')) ??
    edits.find(({ path }) => path.startsWith('/operations/')) ??
    edits[0]
  );
}

function isUndecided({ type, override }: NativePayloadEdit) {
  return type === 'unclassified' && override === undefined;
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

export function reconcilePayloadEdits(
  before: Document,
  after: Document,
  edits: NativePayloadEdit[],
  analyzer: PayloadAnalyzer,
): EffectiveEdit[] {
  const results: EffectiveEdit[] = [];
  const consumed = new Set<NativePayloadEdit>();
  const authoritative = new Map<NativePayloadEdit, Set<NativePayloadEdit>>();
  const unresolved = new Set<NativePayloadEdit>();
  for (const use of matchPayloadUses(before, after)) {
    const priorSchemas = indexPayloadSchemas(use.before);
    const currentSchemas = indexPayloadSchemas(use.after);
    const occurrences = new Map<string, Map<NativePayloadEdit, boolean>>();
    for (const edit of edits) {
      const prior = pathsRelativeTo(
        before,
        edit.path,
        use.before,
        priorSchemas,
      );
      const current = pathsRelativeTo(
        after,
        edit.path,
        use.after,
        currentSchemas,
      );
      const applies = use.applies(edit.path);
      for (const relative of prior.evidence) {
        if (!current.evidence.includes(relative)) continue;
        const group = occurrences.get(relative) ?? new Map();
        group.set(
          edit,
          applies &&
            prior.scope.includes(relative) &&
            current.scope.includes(relative),
        );
        occurrences.set(relative, group);
      }
    }
    const related = new Map<NativePayloadEdit, Map<string, boolean>>();
    for (const [relative, group] of occurrences) {
      const applicable = [...group.keys()].filter((edit) => group.get(edit));
      const overrides = applicable.filter(
        ({ override }) => override !== undefined,
      );
      const native = applicable.filter(({ type }) => type !== 'unclassified');
      const winners = overrides.length ? overrides : native;
      const undecided = [...group.keys()].filter(isUndecided);
      if (winners.length) {
        for (const winner of winners) {
          const evidence =
            authoritative.get(winner) ?? new Set<NativePayloadEdit>();
          for (const edit of group.keys()) evidence.add(edit);
          authoritative.set(winner, evidence);
        }
        for (const edit of undecided) consumed.add(edit);
        if (overrides.length) for (const edit of native) consumed.add(edit);
      } else if (undecided.length) {
        // The decision is local to this use, but its evidence includes every alias.
        for (const [edit, applicable] of group) {
          const paths = related.get(edit) ?? new Map();
          paths.set(relative, applicable);
          related.set(edit, paths);
        }
      }
    }
    if (!related.size) continue;
    if (!use.direction) {
      for (const edit of related.keys()) {
        if (isUndecided(edit)) unresolved.add(edit);
      }
      continue;
    }
    const findings = analyzer.analyze({
      before: use.before,
      after: use.after,
      schemaFormat: use.schemaFormat,
      direction: use.direction,
    });
    const covered = new Map<NativePayloadEdit, Set<string>>();
    for (const finding of findings) {
      if (finding.result === 'unknown') continue;
      const nativeEdits: NativePayloadEdit[] = [];
      const applicableEdits: NativePayloadEdit[] = [];
      for (const [edit, relatives] of related) {
        const paths = [...relatives.keys()].filter((path) =>
          covers(finding, path),
        );
        if (!paths.length) continue;
        nativeEdits.push(edit);
        if (paths.some((path) => relatives.get(path)))
          applicableEdits.push(edit);
        if (isUndecided(edit)) consumed.add(edit);
        const previous = covered.get(edit) ?? new Set();
        for (const path of paths) previous.add(path);
        covered.set(edit, previous);
      }
      if (!nativeEdits.length) continue;
      const native =
        representative(applicableEdits) ??
        representative(nativeEdits.filter(isUndecided));
      if (!native) continue;
      results.push({
        classification:
          finding.result === 'compatible' ? 'non-breaking' : 'breaking',
        classificationSource: 'payload-analyzer',
        native,
        nativeEdits,
        analyzer: { name: analyzer.name, version: analyzer.version },
        operation: use.operation,
        messageName: use.message,
        direction: use.direction,
        schemaPath: finding.path,
        ruleId: finding.ruleId,
        reason: finding.reason,
      });
    }
    for (const [edit, relatives] of related) {
      if (isUndecided(edit) && covered.get(edit)?.size !== relatives.size) {
        unresolved.add(edit);
      }
    }
  }
  const priorSchemas = indexDocumentSchemas(before);
  const currentSchemas = indexDocumentSchemas(after);
  return [
    ...edits.flatMap<EffectiveEdit>((edit) => {
      const evidence = authoritative.get(edit);
      if (evidence)
        return [{ ...nativeDecision(edit), nativeEdits: [...evidence] }];
      if (consumed.has(edit) && !unresolved.has(edit)) return [];
      if (
        isSchemaIdRenumbering(edit) &&
        isSchemaIdPath(edit.path, before, priorSchemas) &&
        isSchemaIdPath(edit.path, after, currentSchemas)
      ) {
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
