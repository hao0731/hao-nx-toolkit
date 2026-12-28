import { posix } from 'node:path';
import type { CompatibilityPolicy } from '../../baseline/compare';
import { projectName, relativePath } from '../../generators/paths';

export interface BreakingOptions {
  against?: string;
  baselineFile?: string;
  baselineEntry?: string;
  onMissingBaseline?: 'fail' | 'skip-new';
  format?: 'text' | 'json';
  reportFile?: string;
  overrideFile?: string;
  payloadAnalyzer?: 'builtin' | 'none';
  policy?: Partial<CompatibilityPolicy>;
  renames?: Record<string, string>;
}

export interface BreakingDefaults {
  value: unknown;
  root?: string;
}

export function resolveBreakingOptions(
  command: BreakingOptions,
  ...defaults: BreakingDefaults[]
): BreakingOptions & { policy: CompatibilityPolicy } {
  const policy: Partial<CompatibilityPolicy> = {};
  const result: BreakingOptions = { against: 'origin/main' };
  for (const { value: layer, root } of [...defaults, { value: command }]) {
    if (layer === undefined) continue;
    if (!layer || typeof layer !== 'object' || Array.isArray(layer))
      throw new Error('AsyncAPI breaking configuration must be an object.');
    const layerOptions = layer as BreakingOptions;
    for (const key of [
      'against',
      'baselineFile',
      'baselineEntry',
      'reportFile',
      'overrideFile',
    ] as const) {
      const value = layerOptions[key];
      if (value !== undefined && (typeof value !== 'string' || !value.trim()))
        throw new Error(
          `AsyncAPI breaking option ${key} must be a non-empty string.`,
        );
    }
    if (layerOptions.against && layerOptions.baselineFile)
      throw new Error(
        'Choose either against or baselineFile at each configuration level.',
      );
    if (layerOptions.against || layerOptions.baselineFile) {
      delete result.against;
      delete result.baselineFile;
      delete result.baselineEntry;
    }
    if (
      layerOptions.payloadAnalyzer !== undefined &&
      layerOptions.payloadAnalyzer !== 'builtin' &&
      layerOptions.payloadAnalyzer !== 'none'
    )
      throw new Error('Set payloadAnalyzer to builtin or none.');
    if (layerOptions.policy !== undefined) {
      const layerPolicy = layerOptions.policy;
      if (
        !layerPolicy ||
        typeof layerPolicy !== 'object' ||
        Array.isArray(layerPolicy) ||
        Object.keys(layerPolicy).some(
          (key) => key !== 'mode' && key !== 'unclassified',
        )
      )
        throw new Error(
          'AsyncAPI breaking policy must be an object with mode or unclassified.',
        );
      if (layerPolicy.mode !== undefined) {
        if (layerPolicy.mode !== 'enforce' && layerPolicy.mode !== 'warn')
          throw new Error('Set policy.mode to enforce or warn.');
        policy.mode = layerPolicy.mode;
      }
      if (layerPolicy.unclassified !== undefined) {
        if (
          layerPolicy.unclassified !== 'error' &&
          layerPolicy.unclassified !== 'warn'
        )
          throw new Error('Set policy.unclassified to error or warn.');
        policy.unclassified = layerPolicy.unclassified;
      }
    }
    Object.assign(result, layerOptions);
    if (layerOptions.overrideFile !== undefined) {
      result.overrideFile = posix.join(
        root ?? '.',
        relativePath(layerOptions.overrideFile, 'overrideFile'),
      );
    }
  }
  if (result.baselineEntry) {
    if (result.baselineFile)
      throw new Error('baselineEntry applies only to a Git baseline.');
    result.baselineEntry = relativePath(result.baselineEntry, 'baselineEntry');
  }
  if (result.format !== undefined && !['json', 'text'].includes(result.format))
    throw new Error('Set format to text or json.');
  if (
    result.onMissingBaseline !== undefined &&
    !['fail', 'skip-new'].includes(result.onMissingBaseline)
  )
    throw new Error('Set onMissingBaseline to fail or skip-new.');
  if (result.renames !== undefined) {
    if (
      !result.renames ||
      typeof result.renames !== 'object' ||
      Array.isArray(result.renames)
    )
      throw new Error(
        'renames must map old project names to new project names.',
      );
    for (const [oldName, newName] of Object.entries(result.renames)) {
      if (
        typeof newName !== 'string' ||
        projectName(oldName) === projectName(newName)
      )
        throw new Error('renames must map distinct old and new project names.');
    }
  }
  const mode = policy.mode ?? 'enforce';
  return {
    ...result,
    policy: {
      mode,
      unclassified: policy.unclassified ?? (mode === 'warn' ? 'warn' : 'error'),
    },
  };
}
