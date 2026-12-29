import type { NativePayloadEdit } from '../payload-reconcile';

const nativeClassifications = [
  'breaking',
  'non-breaking',
  'unclassified',
] as const;
export type NativeClassification = (typeof nativeClassifications)[number];
export type NativeOverride = Record<
  string,
  Record<NativePayloadEdit['action'], NativeClassification>
>;

export function parseOverride(text: string): NativeOverride {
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
}

export function readNativeOverride(
  file: string | undefined,
  read: (path: string) => string | null,
): NativeOverride | undefined {
  if (file === undefined) return undefined;
  try {
    const text = read(file);
    if (text === null)
      throw new Error('File does not exist or is not a regular file.');
    return parseOverride(text);
  } catch (cause) {
    throw new Error(
      `Invalid AsyncAPI overrideFile "${file}": ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}
