import { minimatch } from 'minimatch';
import type { NxJsonConfiguration, PluginConfiguration } from '@nx/devkit';
import { relativePath } from '../generators/paths';

import { graphErrorPolicy } from '../diagnostics/graph';

export const asyncapiPlugin = '@hao-nx-toolkit/asyncapi';

const defaults = {
  validateTargetName: 'validate',
  lintTargetName: 'lint',
  bundleTargetName: 'bundle',
  breakingTargetName: 'breaking',
  codegenTargetName: 'codegen',
  checkGeneratedTargetName: 'check-generated',
  checkDeletionsTargetName: 'check-deletions',
};

type GovernanceOptions = {
  lintPolicyUnverifiable?: 'fail' | 'warn';
};

function parseGovernanceOptions(value: unknown): GovernanceOptions | undefined {
  if (value === undefined) return undefined;
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key !== 'lintPolicyUnverifiable')
  ) {
    throw new Error(
      'AsyncAPI breaking.governance must be an object with lintPolicyUnverifiable.',
    );
  }
  const { lintPolicyUnverifiable } = value as {
    lintPolicyUnverifiable?: unknown;
  };
  if (
    lintPolicyUnverifiable !== undefined &&
    lintPolicyUnverifiable !== 'fail' &&
    lintPolicyUnverifiable !== 'warn'
  ) {
    throw new Error(
      'Set breaking.governance.lintPolicyUnverifiable to fail or warn.',
    );
  }
  return { lintPolicyUnverifiable };
}

export type ResolvedAsyncApiPluginOptions = typeof defaults & {
  onGraphError: 'throw' | 'report';
  bundleDirectory: string;
  breaking?: Record<string, unknown> & { governance?: GovernanceOptions };
};
export type AsyncApiPluginOptions = Partial<ResolvedAsyncApiPluginOptions>;

export function parseAsyncApiPluginOptions(
  options?: unknown,
): ResolvedAsyncApiPluginOptions {
  if (options === undefined) options = {};
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('AsyncAPI plugin options must be an object.');
  }
  const result: ResolvedAsyncApiPluginOptions = {
    ...defaults,
    onGraphError: 'throw',
    bundleDirectory: 'dist/contracts/asyncapi',
  };
  for (const [key, value] of Object.entries(options)) {
    if (key === 'onGraphError') {
      result.onGraphError = graphErrorPolicy(value);
    } else if (
      key === 'breaking' &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      const breaking = value as Record<string, unknown>;
      const governance = parseGovernanceOptions(breaking.governance);
      result.breaking = { ...breaking, ...(governance && { governance }) };
    } else if (key === 'bundleDirectory' && typeof value === 'string') {
      result.bundleDirectory = relativePath(value, 'bundleDirectory');
      if (
        /[[\]{}()*?!]/.test(result.bundleDirectory) ||
        result.bundleDirectory
          .split('/')
          .some((part) => /^(?:\.git|\.nx|node_modules)$/i.test(part))
      ) {
        throw new Error(
          'bundleDirectory must be a literal Nx output path outside reserved directories and without glob characters or parentheses.',
        );
      }
    } else if (
      Object.hasOwn(defaults, key) &&
      typeof value === 'string' &&
      /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(value)
    ) {
      result[key as keyof typeof defaults] = value;
    } else {
      throw new Error(
        `Invalid AsyncAPI plugin option "${key}". Check the options in nx.json.`,
      );
    }
  }
  const contractTargets = [
    result.validateTargetName,
    result.lintTargetName,
    result.bundleTargetName,
    result.breakingTargetName,
  ];
  if (
    new Set(contractTargets).size !== contractTargets.length ||
    result.codegenTargetName === result.checkGeneratedTargetName
  ) {
    throw new Error(
      'AsyncAPI target names on the same project must be distinct.',
    );
  }
  return result;
}

export function readAsyncApiPluginOptions(
  nxJson: Pick<NxJsonConfiguration, 'plugins'>,
): ResolvedAsyncApiPluginOptions {
  const entries =
    nxJson.plugins?.filter(
      (entry) =>
        (typeof entry === 'string' ? entry : entry.plugin) === asyncapiPlugin,
    ) ?? [];
  if (entries.length !== 1) {
    throw new Error(`Expected one ${asyncapiPlugin} registration in nx.json.`);
  }
  const entry = entries[0];
  return parseAsyncApiPluginOptions(
    typeof entry === 'string' ? undefined : entry.options,
  );
}

function matchesManifest(
  file: string,
  patterns: string[] | undefined,
  fallback: boolean,
) {
  if (!patterns?.length) return fallback;
  // As in Nx plugin registration, the last matching include or exclude wins.
  let selected = patterns[0].startsWith('!');
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!');
    if (minimatch(file, negated ? pattern.slice(1) : pattern, { dot: true }))
      selected = !negated;
  }
  return selected;
}

export function matchesPluginManifest(
  file: string,
  registration: PluginConfiguration,
) {
  return (
    typeof registration === 'string' ||
    (matchesManifest(file, registration.include, true) &&
      !matchesManifest(file, registration.exclude, false))
  );
}
