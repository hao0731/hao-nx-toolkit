import { projectName, relativePath } from '../../generators/paths';

export interface BreakingOptions {
  against?: string;
  baselineFile?: string;
  baselineEntry?: string;
  onMissingBaseline?: 'fail' | 'skip-new';
  format?: 'text' | 'json';
  reportFile?: string;
  renames?: Record<string, string>;
}

export function resolveBreakingOptions(
  command: BreakingOptions,
  ...defaults: unknown[]
): BreakingOptions {
  const result: BreakingOptions = { against: 'origin/main' };
  for (const layer of [...defaults, command]) {
    if (layer === undefined) continue;
    if (!layer || typeof layer !== 'object' || Array.isArray(layer))
      throw new Error('AsyncAPI breaking configuration must be an object.');
    const layerOptions = layer as BreakingOptions;
    for (const key of [
      'against',
      'baselineFile',
      'baselineEntry',
      'reportFile',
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
    Object.assign(result, layerOptions);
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
  return result;
}
