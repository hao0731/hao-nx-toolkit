import { readWorkspaceFile } from '../config/files';
import { resolveAsyncApiTool } from '../tools/resolve';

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

type NativeEdit = {
  action: 'add' | 'remove' | 'edit';
  path: string;
  type: NativeClassification;
  isArrayIndex?: boolean;
  before?: unknown;
  after?: unknown;
};

export interface Finding {
  classification: Classification;
  action: Decision;
  severity: 'breaking' | 'non-breaking' | 'review-required' | 'error';
  ruleId?: string;
  location: string;
  message: string;
  path?: string;
  project?: string;
  policy?: CompatibilityPolicy;
  nativeAction?: NativeEdit['action'];
  isArrayIndex?: boolean;
  before?: unknown;
  after?: unknown;
}

type Document = Record<string, unknown>;

type NativeOverride = Record<
  string,
  Record<NativeEdit['action'], NativeClassification>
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

export function resolveComparisonEngine(root: string) {
  const tool = resolveAsyncApiTool(root, '@asyncapi/diff');
  const { diff } = tool.load() as {
    diff: (
      before: Document,
      after: Document,
      config: { override?: NativeOverride },
    ) => {
      getOutput(): { changes: NativeEdit[] };
    };
  };
  return {
    version: tool.version,
    compare(
      before: Document,
      after: Document,
      policy: CompatibilityPolicy,
      override?: NativeOverride,
    ): Finding[] {
      try {
        return diff(before, after, { override })
          .getOutput()
          .changes.map(({ action, path, type, ...details }) => ({
            ...details,
            classification: type,
            action: contentAction(type, policy),
            severity: type === 'unclassified' ? 'review-required' : type,
            nativeAction: action,
            location: path,
            path,
            message: `AsyncAPI ${action} at ${path || '/'} classified as ${type}.`,
          }));
      } catch (cause) {
        throw new Error(
          `@asyncapi/diff could not compare the AsyncAPI bundles: ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        );
      }
    },
  };
}
