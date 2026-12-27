import type { CompatibilityOptions } from '../executors/compatibility';

export function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function readPolicySource(value: unknown, label: string) {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new Error(`${label}.policy must be an object.`);
  const { source } = value;
  if (source !== undefined && source !== 'current' && source !== 'baseline') {
    throw new Error(`${label}.policy.source must be current or baseline.`);
  }
  return source;
}

export function readPolicy(
  value: unknown,
  label: string,
): CompatibilityOptions['policy'] {
  const source = readPolicySource(value, label);
  if (!isObject(value)) return undefined;
  const { mode } = value;
  if (mode !== undefined && mode !== 'enforce' && mode !== 'warn') {
    throw new Error(`${label}.policy.mode must be enforce or warn.`);
  }
  if (Object.keys(value).some((key) => key !== 'mode' && key !== 'source')) {
    throw new Error(`${label}.policy accepts only mode and source.`);
  }
  return { mode, source };
}

export function assertBaselinePolicyOptions(
  invocation: CompatibilityOptions['policy'],
  baselineFile?: string,
) {
  if (baselineFile !== undefined) {
    throw new Error(
      'policy.source=baseline requires a Git baseline. Use against and remove baselineFile, or choose policy.source=current for the artifact.',
    );
  }
  if (invocation?.mode !== undefined) {
    throw new Error(
      'policy.mode cannot be overridden with policy.source=baseline. Remove the mode override to use the Git baseline policy.',
    );
  }
}
