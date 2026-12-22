import { parseBreakingOptions, type BreakingOptions } from './breaking';
import { defaultBundleDirectory, normalizeBundleDirectory } from './paths';
import { readObject, readString, readStringList, validateKeys } from './values';

import { graphErrorPolicy } from '../diagnostics/graph';

export interface OpenApiPluginOptions {
  onGraphError?: 'throw' | 'report';
  lintTargetName?: string;
  bundleTargetName?: string;
  breakingTargetName?: string;
  bundleDirectory?: string;
  breaking?: BreakingOptions;
  include?: string[];
}

export type ResolvedOpenApiPluginOptions = Required<OpenApiPluginOptions>;

const targetKeys = [
  'lintTargetName',
  'bundleTargetName',
  'breakingTargetName',
] as const;

const defaultTargets: Record<(typeof targetKeys)[number], string> = {
  lintTargetName: 'lint',
  bundleTargetName: 'bundle',
  breakingTargetName: 'breaking',
};

function normalizeInclude(pattern: string, label: string): string {
  const portable = pattern.replaceAll('\\', '/');
  if (
    portable.startsWith('/') ||
    /^[A-Za-z]:/.test(portable) ||
    portable.split('/').includes('..')
  ) {
    throw new Error(
      `${label} must use workspace-relative discovery globs, such as "contracts/**".`,
    );
  }
  return portable.replace(/^\.\//, '');
}

export function parseOpenApiPluginOptions(
  value: unknown = {},
  label = 'nx.json @hao-nx-toolkit/openapi options',
): ResolvedOpenApiPluginOptions {
  const options = readObject(value, label);
  validateKeys(
    options,
    [...targetKeys, 'bundleDirectory', 'breaking', 'include', 'onGraphError'],
    label,
  );
  const parsed: ResolvedOpenApiPluginOptions = {
    ...defaultTargets,
    onGraphError: graphErrorPolicy(options.onGraphError),
    bundleDirectory:
      options.bundleDirectory === undefined
        ? defaultBundleDirectory
        : normalizeBundleDirectory(
            options.bundleDirectory,
            `${label}.bundleDirectory`,
          ),
    breaking: parseBreakingOptions(options.breaking, `${label}.breaking`),
    include: readStringList(options.include, `${label}.include`).map(
      (pattern) => normalizeInclude(pattern, `${label}.include`),
    ),
  };
  const usedTargets = new Map<string, string>();
  for (const key of targetKeys) {
    const name =
      options[key] === undefined
        ? defaultTargets[key]
        : readString(options[key], `${label}.${key}`);
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(name)) {
      throw new Error(
        `${label}.${key} must be a target name such as "verify-api".`,
      );
    }
    parsed[key] = name;
    const other = usedTargets.get(name);
    if (other) {
      throw new Error(
        `${label}: ${other} and ${key} both use "${name}". Choose distinct target names.`,
      );
    }
    usedTargets.set(name, key);
  }
  return parsed;
}
