import { posix } from 'node:path';
import { parse } from 'yaml';
import { normalizeRelativePath } from '../config';
import type { GitBaseline } from './git';

const conventionalConfigs = [
  'redocly.yaml',
  'redocly.yml',
  '.redocly.yaml',
  '.redocly.yml',
];
const builtInPresets = new Set([
  'recommended',
  'recommended-strict',
  'minimal',
  'spec',
]);

export function validateHistoricalConfig(
  snapshot: GitBaseline,
  entry: string,
  explicit?: string,
): void {
  const configPaths = [];
  if (explicit !== undefined) {
    configPaths.push(
      normalizeRelativePath(explicit, 'historical Redocly config'),
    );
  } else {
    // A manually selected baselineEntry may omit metadata. Inspect conventional
    // configs that could apply to it so a historical transformation is visible.
    let directory = posix.dirname(entry);
    for (;;) {
      configPaths.push(
        ...conventionalConfigs.map((file) => posix.join(directory, file)),
      );
      if (directory === '.') break;
      directory = posix.dirname(directory);
    }
  }

  for (const path of configPaths) {
    const bytes = snapshot.read(path);
    if (!bytes) {
      if (explicit !== undefined) {
        throw new Error(`Missing historical Redocly config "${path}".`);
      }
      continue;
    }
    const config: unknown = parse(bytes.toString('utf8'), { merge: true });
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error(`Invalid historical Redocly config "${path}".`);
    }
    for (const [key, value] of Object.entries(config)) {
      if (key === 'rules') continue;
      if (key === 'extends') {
        const presets = Array.isArray(value) ? value : [value];
        if (presets.every((preset) => builtInPresets.has(preset))) continue;
      }
      if (key === 'apis' && hasOnlyApiRootsAndRules(value)) continue;
      if (
        ['plugins', 'preprocessors', 'decorators'].includes(key) &&
        value &&
        typeof value === 'object' &&
        Object.keys(value).length === 0
      ) {
        continue;
      }
      throw new Error(
        `Historical Redocly config "${path}" uses "${key}" settings that cannot be safely applied to a Git baseline.`,
      );
    }
  }
}

function hasOnlyApiRootsAndRules(value: unknown): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (api) =>
        api &&
        typeof api === 'object' &&
        !Array.isArray(api) &&
        Object.keys(api).every((key) => key === 'root' || key === 'rules'),
    )
  );
}
