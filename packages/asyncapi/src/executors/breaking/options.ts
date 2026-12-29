import { posix } from 'node:path';
import {
  completePolicy,
  readPolicyFields,
  readPolicySelection,
  type PolicySelection,
  type PolicySource,
  type ReportedPolicy,
} from '../../baseline/compatibility-policy';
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
  shadow?: boolean;
  policy?: PolicySelection;
  renames?: Record<string, string>;
}

export interface BreakingDefaults {
  value: unknown;
  root?: string;
}

export function resolveBreakingOptions(
  command: BreakingOptions,
  ...defaults: BreakingDefaults[]
): BreakingOptions & { policy: ReportedPolicy } {
  const policies: PolicySelection[] = [];
  let source: PolicySource = 'current';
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
    if (
      layerOptions.shadow !== undefined &&
      typeof layerOptions.shadow !== 'boolean'
    )
      throw new Error('Set shadow to true or false.');
    const selection = readPolicySelection(layerOptions.policy);
    source = selection.source ?? source;
    policies.push(selection);
    Object.assign(result, layerOptions);
    if (layerOptions.overrideFile !== undefined) {
      result.overrideFile = posix.join(
        root ?? '.',
        relativePath(layerOptions.overrideFile, 'overrideFile'),
      );
    }
  }
  if (source === 'baseline') {
    if (result.baselineFile)
      throw new Error(
        'policy.source=baseline requires a Git baseline. Use --against instead of baselineFile.',
      );
    if (
      command.policy?.mode !== undefined ||
      command.policy?.unclassified !== undefined
    )
      throw new Error(
        'Do not set policy.mode or policy.unclassified explicitly with policy.source=baseline.',
      );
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
  const fields =
    source === 'current'
      ? Object.assign({}, ...policies.map(readPolicyFields))
      : {};
  return { ...result, policy: completePolicy(source, fields) };
}
