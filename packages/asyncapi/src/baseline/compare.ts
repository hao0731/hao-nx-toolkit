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

import { nativeDocument } from './semantic/native-document';
import { observePayloadChanges, pathsOverlap } from './semantic/preview';

const nativeClassifications = [
  'breaking',
  'non-breaking',
  'unclassified',
] as const;
export type NativeClassification = (typeof nativeClassifications)[number];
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
  isArrayIndex?: boolean;
  before?: unknown;
  after?: unknown;
}

type Document = Record<string, unknown>;

type NativeOverride = Record<
  string,
  Record<NativePayloadEdit['action'], NativeClassification>
>;

export function readOverride(
  root: string,
  file?: string,
): NativeOverride | undefined {
  if (file === undefined) return undefined;
  try {
    const text = readWorkspaceFile(root, file);
    if (text === null)
      throw new Error('File does not exist or is not a regular file.');
    const overrides: unknown = JSON.parse(text);
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))
      throw new Error('Expected a JSON object keyed by JSON Pointer patterns.');
    for (const [pattern, classifier] of Object.entries(overrides)) {
      if (!pattern.startsWith('/') || /~(?![01])/.test(pattern))
        throw new Error(`Invalid JSON Pointer pattern "${pattern}".`);
      if (
        !classifier ||
        typeof classifier !== 'object' ||
        Array.isArray(classifier) ||
        Object.keys(classifier).length !== 3 ||
        !['add', 'remove', 'edit'].every(
          (action) =>
            Object.hasOwn(classifier, action) &&
            nativeClassifications.includes(classifier[action]),
        )
      )
        throw new Error(
          `"${pattern}" must define add, remove and edit using breaking, non-breaking or unclassified.`,
        );
    }
    return overrides as NativeOverride;
  } catch (cause) {
    throw new Error(
      `Invalid AsyncAPI overrideFile "${file}": ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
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
  const { native, nativeEdits, classification, reason, path, ...metadata } =
    edit;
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
    location: native?.path ?? path ?? '',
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
  direction: NonNullable<Finding['direction']>;
  schemaPath: string;
  ruleId: string;
  reason: string;
  analyzer?: Finding['analyzer'];
  schemaFormats?: Finding['schemaFormats'];
  active: (PreviewDecision & Pick<Finding, 'classificationSource' | 'path'>)[];
  proposed: PreviewDecision;
  native: (ReturnType<typeof nativeEvidence> & { applicable: boolean })[];
}

function previewFindings(
  observations: ReturnType<typeof observePayloadChanges>['observations'],
  policy: CompatibilityPolicy,
  effective: ReadonlyMap<EffectiveEdit, Finding>,
): PreviewFinding[] {
  return observations.map(
    ({
      operation,
      message,
      direction,
      verdict,
      native,
      analyzer,
      schemaFormats,
    }) => {
      const applicable = new Set(
        native.filter(({ applicable }) => applicable).map(({ edit }) => edit),
      );
      const active = [...effective.keys()]
        .filter((edit) =>
          edit.operation === undefined
            ? edit.native !== undefined && applicable.has(edit.native)
            : edit.operation === operation &&
              edit.messageName === message &&
              edit.direction === direction &&
              edit.schemaPath !== undefined &&
              pathsOverlap(edit.schemaPath, verdict.path),
        )
        .flatMap((edit) => {
          const finding = effective.get(edit);
          return finding
            ? [
                {
                  classification: edit.classification,
                  classificationSource: edit.classificationSource,
                  action: finding.action,
                  path: finding.path,
                },
              ]
            : [];
        });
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
    },
  );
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
    const findings = new Map(
      effective.map((edit) => [edit, toFinding(edit, policy)]),
    );
    return {
      findings: [...findings.values()],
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
