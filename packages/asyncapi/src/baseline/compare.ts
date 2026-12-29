import type { ComparisonBundle } from './bundle';
import type { PolicyReport } from './compatibility-policy';
import { readWorkspaceFile } from '../config/files';
import { resolveAsyncApiTool } from '../tools/resolve';
import {
  builtinPayloadAnalyzer,
  type PayloadAnalyzer,
} from './payload-analyzer';
import {
  nativeDecision,
  reconcilePayloadEdits,
  type EffectiveEdit,
  type NativePayloadEdit,
} from './payload-reconcile';

import { observeMessageChanges } from './messages';
import { observeBindingChanges } from './bindings';
import {
  readNativeOverride,
  type NativeClassification,
  type NativeOverride,
} from './governance/override';
import { nativeDocument } from './semantic/native-document';
import {
  observePayloadChanges,
  type ChangeObservation,
} from './semantic/preview';

export type { NativeClassification } from './governance/override';
export type Classification = NativeClassification | 'review-required' | 'error';
export type Decision = 'pass' | 'warn' | 'fail';

export interface CompatibilityPolicy {
  mode: 'enforce' | 'warn';
  unclassified: 'error' | 'warn';
}

const contentAction = (
  classification: NativeClassification,
  { mode, unclassified }: CompatibilityPolicy,
): Decision => {
  if (classification === 'non-breaking') return 'pass';
  const warns =
    classification === 'breaking' ? mode === 'warn' : unclassified === 'warn';
  return warns ? 'warn' : 'fail';
};

export interface Finding extends Partial<PolicyReport> {
  classification: Classification;
  action: Decision;
  severity: 'breaking' | 'non-breaking' | 'review-required' | 'error';
  ruleId?: string;
  location: string;
  message: string;
  path?: string;
  project?: string;
  nativeAction?: NativePayloadEdit['action'];
  nativeClassification?: NativeClassification;
  classificationSource?: EffectiveEdit['classificationSource'];
  nativeEdits?: ReturnType<typeof nativeEvidence>[];
  analyzer?: EffectiveEdit['analyzer'];
  schemaFormats?: EffectiveEdit['schemaFormats'];
  semanticResult?: EffectiveEdit['semanticResult'];
  operation?: string;
  direction?: EffectiveEdit['direction'];
  messageName?: string;
  schemaPath?: string;
  counterexample?: unknown;
  counterexampleReason?: string;
  changedConstraint?: { before?: unknown; after?: unknown };
  isArrayIndex?: boolean;
  before?: unknown;
  after?: unknown;
}

type Document = Record<string, unknown>;

export function readOverride(root: string, file?: string) {
  return readNativeOverride(file, (path) => readWorkspaceFile(root, path));
}

function nativeEvidence({
  type,
  action,
  override,
  ...evidence
}: NativePayloadEdit) {
  return {
    ...evidence,
    nativeClassification: type,
    nativeAction: action,
    ...(override === undefined ? {} : { overrideClassification: override }),
  };
}

function toFinding(edit: EffectiveEdit, policy: CompatibilityPolicy): Finding {
  const {
    native,
    nativeEdits,
    classification,
    reason,
    path,
    reportPath,
    ...metadata
  } = edit;
  const evidence = native === undefined ? { path } : nativeEvidence(native);
  return {
    ...evidence,
    ...metadata,
    ...(nativeEdits === undefined
      ? {}
      : { nativeEdits: nativeEdits.map(nativeEvidence) }),
    classification,
    action: contentAction(classification, policy),
    severity:
      classification === 'unclassified' ? 'review-required' : classification,
    location: reportPath ?? native?.path ?? path ?? '',
    message:
      reason ??
      `AsyncAPI ${native?.action ?? 'change'} at ${native?.path || edit.path || '/'} classified as ${classification}.`,
  };
}

export interface PreviewDecision {
  classification: NativeClassification;
  action: Decision;
}

export interface PreviewFinding {
  project?: string;
  operation: string;
  messageName: string;
  direction?: Finding['direction'];
  location?: string;
  schemaPath: string;
  ruleId: string;
  reason: string;
  analyzer?: Finding['analyzer'];
  schemaFormats?: Finding['schemaFormats'];
  active: (PreviewDecision & Pick<Finding, 'classificationSource' | 'path'>)[];
  proposed: PreviewDecision;
  native: (ReturnType<typeof nativeEvidence> & { applicable: boolean })[];
}

function matchesObservation(
  edit: EffectiveEdit,
  observation: ChangeObservation,
): boolean {
  const { operation, message, direction, reportPath, verdict, native } =
    observation;
  const nativeEdits = new Set(native.map(({ edit }) => edit));
  const scoped = edit.nativeEdits;
  // Reply reconciliation may omit anonymous parser IDs from the evidence.
  if (
    scoped === undefined ||
    (!observation.reply && scoped.length !== native.length) ||
    !scoped.every((edit) => nativeEdits.has(edit))
  ) {
    return false;
  }
  if (
    edit.operation !== operation ||
    edit.messageName !== message ||
    edit.direction !== direction ||
    edit.reportPath !== reportPath ||
    edit.ruleId !== verdict.ruleId
  ) {
    return false;
  }

  if (edit.classificationSource === 'override') {
    return native.some(
      (entry) =>
        entry.applicable &&
        entry.edit === edit.native &&
        (edit.schemaPath === verdict.path ||
          entry.scopedPaths.some((path) => path === edit.schemaPath)),
    );
  }
  return (
    edit.schemaPath === verdict.path &&
    (edit.semanticResult === verdict.result ||
      native.some(
        (entry) => entry.applicable && entry.edit.override !== undefined,
      ))
  );
}

function previewFindings(
  observations: ChangeObservation[],
  policy: CompatibilityPolicy,
  effective: ReadonlyMap<EffectiveEdit, Finding>,
): PreviewFinding[] {
  type Result = [EffectiveEdit, Finding];
  const unscoped: Result[] = [];
  const scoped = new Map<NativePayloadEdit[], Result[]>();
  for (const result of effective) {
    const [edit] = result;
    if (edit.operation === undefined || edit.nativeEdits === undefined) {
      unscoped.push(result);
      continue;
    }
    const group = scoped.get(edit.nativeEdits) ?? [];
    group.push(result);
    scoped.set(edit.nativeEdits, group);
  }
  // Reconciliation shares one evidence array across all decisions from an
  // observation and emits the groups in observation order. Consume each
  // group once so distinct observations can share even identical evidence.
  const groups = scoped.values();
  let nextGroup = groups.next().value;

  return observations.map((observation) => {
    const {
      operation,
      message,
      direction,
      verdict,
      native,
      analyzer,
      schemaFormats,
      reportPath,
    } = observation;
    const applicable = new Set(
      native.filter(({ applicable }) => applicable).map(({ edit }) => edit),
    );
    const decisions = unscoped.filter(
      ([{ native }]) => native !== undefined && applicable.has(native),
    );
    if (nextGroup?.some(([edit]) => matchesObservation(edit, observation))) {
      decisions.push(...nextGroup);
      nextGroup = groups.next().value;
    }
    const active = decisions.map(([edit, finding]) => ({
      classification: edit.classification,
      classificationSource: edit.classificationSource,
      action: finding.action,
      path: finding.path,
    }));
    const classification =
      verdict.result === 'incompatible'
        ? 'breaking'
        : verdict.result === 'compatible'
          ? 'non-breaking'
          : 'unclassified';
    return {
      operation,
      messageName: message,
      direction,
      ...(reportPath && { location: reportPath }),
      schemaPath: verdict.path,
      ruleId: verdict.ruleId,
      reason: verdict.reason,
      analyzer,
      schemaFormats,
      active,
      proposed: {
        classification,
        action: contentAction(classification, policy),
      },
      native: native.map(({ edit, applicable }) => ({
        ...nativeEvidence(edit),
        applicable,
      })),
    };
  });
}

const differentClassification = (value: NativeClassification) =>
  value === 'breaking' ? 'non-breaking' : 'breaking';

function probeOverrides(overrides: NativeOverride): NativeOverride {
  return Object.fromEntries(
    Object.entries(overrides).map(([path, rules]) => [
      path,
      {
        add: differentClassification(rules.add),
        remove: differentClassification(rules.remove),
        edit: differentClassification(rules.edit),
      },
    ]),
  );
}

type ComparisonInputs = [
  baseline: ComparisonBundle,
  revision: ComparisonBundle,
  policy: CompatibilityPolicy,
  override?: NativeOverride,
  analyzer?: PayloadAnalyzer | null,
];

export function resolveComparisonEngine(root: string) {
  const tool = resolveAsyncApiTool(root, '@asyncapi/diff');
  const { diff } = tool.load() as {
    diff: (
      before: Document,
      after: Document,
      config: { override?: NativeOverride },
    ) => {
      getOutput(): { changes: NativePayloadEdit[] };
    };
  };
  function compare(
    shadow: boolean,
    ...[
      baseline,
      revision,
      policy,
      override,
      analyzer = builtinPayloadAnalyzer,
    ]: ComparisonInputs
  ) {
    const { document: before, references: beforeReferences } = baseline;
    const { document: after, references: afterReferences } = revision;
    let native: NativePayloadEdit[];
    try {
      const nativeBefore = nativeDocument(before);
      const nativeAfter = nativeDocument(after);
      native = diff(nativeBefore, nativeAfter, {}).getOutput().changes;
      if (override && Object.keys(override).length) {
        const effective = diff(nativeBefore, nativeAfter, {
          override,
        }).getOutput().changes;
        // The native engine exposes classification but not the matched rule.
        // Change every override's classification while retaining all patterns.
        // Only edits that match an override can change classification.
        const probe = diff(nativeBefore, nativeAfter, {
          override: probeOverrides(override),
        }).getOutput().changes;
        native = native.map((edit, index) => {
          const selected = effective[index];
          const alternate = probe[index];
          if (
            selected?.path !== edit.path ||
            selected.action !== edit.action ||
            alternate?.path !== edit.path ||
            alternate.action !== edit.action
          )
            throw new Error(
              'Override classification returned different native edits.',
            );
          return selected.type === alternate.type
            ? edit
            : { ...edit, override: selected.type };
        });
      }
    } catch (cause) {
      throw new Error(
        `@asyncapi/diff could not compare the AsyncAPI bundles: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }
    const analysis =
      analyzer || shadow
        ? observePayloadChanges(
            baseline,
            revision,
            analyzer ?? builtinPayloadAnalyzer,
            native,
          )
        : undefined;
    if (analysis) {
      const { addresses, messages } = observeMessageChanges(
        baseline,
        revision,
        native,
        analyzer ?? builtinPayloadAnalyzer,
      );
      analysis.observations.unshift(...addresses);
      analysis.observations.push(
        ...messages,
        ...observeBindingChanges(
          baseline,
          revision,
          native,
          analyzer ?? builtinPayloadAnalyzer,
        ),
      );
    }
    const effective = analyzer
      ? reconcilePayloadEdits(
          before,
          after,
          native,
          analyzer,
          {
            before: beforeReferences,
            after: afterReferences,
          },
          analysis,
        )
      : native.map(nativeDecision);
    const findings = new Map<EffectiveEdit, Finding>();
    const listOverrides = new Map<NativePayloadEdit, Finding>();
    for (const edit of effective) {
      const listOverride =
        edit.classificationSource === 'override' &&
        edit.ruleId === 'operation-message-selection' &&
        edit.native?.path === edit.reportPath
          ? edit.native
          : undefined;
      // Each semantic partition retains the governing list edit in its
      // preview. The matched native override has one active policy decision.
      const shared = listOverride && listOverrides.get(listOverride);
      const finding = shared ?? toFinding(edit, policy);
      if (listOverride && !shared) listOverrides.set(listOverride, finding);
      findings.set(edit, finding);
    }
    return {
      findings: [...new Set(findings.values())],
      preview:
        shadow && analysis
          ? previewFindings(analysis.observations, policy, findings)
          : [],
    };
  }
  return {
    version: tool.version,
    compare: (...args: ComparisonInputs) => compare(false, ...args).findings,
    compareWithPreview: (...args: ComparisonInputs) => compare(true, ...args),
  };
}
