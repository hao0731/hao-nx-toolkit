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
  const { native, nativeEdits, classification, reason, ...metadata } = edit;
  const evidence = nativeEvidence(native);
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
    location: native.path,
    message:
      reason ??
      `AsyncAPI ${native.action} at ${native.path || '/'} classified as ${classification}.`,
  };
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
  return {
    version: tool.version,
    compare(
      { document: before, references: beforeReferences }: ComparisonBundle,
      { document: after, references: afterReferences }: ComparisonBundle,
      policy: CompatibilityPolicy,
      override?: NativeOverride,
      analyzer: PayloadAnalyzer | null = builtinPayloadAnalyzer,
    ): Finding[] {
      let native: NativePayloadEdit[];
      try {
        native = diff(before, after, {}).getOutput().changes;
        if (override && Object.keys(override).length) {
          const effective = diff(before, after, { override }).getOutput()
            .changes;
          // The native engine exposes classification but not the matched rule.
          // Change every override's classification while retaining all patterns.
          // Only edits that match an override can change classification.
          const probe = diff(before, after, {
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
      const effective = analyzer
        ? reconcilePayloadEdits(before, after, native, analyzer, {
            before: beforeReferences,
            after: afterReferences,
          })
        : native.map(nativeDecision);
      return effective.map((edit) => toFinding(edit, policy));
    },
  };
}
