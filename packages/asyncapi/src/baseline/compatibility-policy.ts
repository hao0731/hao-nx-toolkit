import type { CompatibilityPolicy } from './compare';

export type PolicySource = 'current' | 'baseline';
export type PolicySelection = Partial<CompatibilityPolicy> & {
  source?: PolicySource;
};
export type ReportedPolicy = CompatibilityPolicy & { source: PolicySource };

export interface PolicyOrigin {
  revision: string;
  project?: string;
  fields: Record<
    keyof CompatibilityPolicy,
    'project' | 'workspace' | 'default'
  >;
  reason?: 'new-project';
}

export interface PolicyReport {
  policy: ReportedPolicy;
  policyOrigin?: PolicyOrigin;
}

export function readPolicySelection(value: unknown): PolicySelection {
  if (value === undefined) return {};
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => key !== 'source' && key !== 'mode' && key !== 'unclassified',
    )
  ) {
    throw new Error(
      'AsyncAPI breaking policy must be an object with source, mode or unclassified.',
    );
  }
  const policy = value as PolicySelection;
  if (
    policy.source !== undefined &&
    policy.source !== 'current' &&
    policy.source !== 'baseline'
  )
    throw new Error('Set policy.source to current or baseline.');
  return policy;
}

export function readPolicyFields(
  value: PolicySelection,
): Partial<CompatibilityPolicy> {
  const { mode, unclassified } = value;
  if (mode !== undefined && mode !== 'enforce' && mode !== 'warn')
    throw new Error('Set policy.mode to enforce or warn.');
  if (
    unclassified !== undefined &&
    unclassified !== 'error' &&
    unclassified !== 'warn'
  )
    throw new Error('Set policy.unclassified to error or warn.');
  return {
    ...(mode !== undefined && { mode }),
    ...(unclassified !== undefined && { unclassified }),
  };
}

export function completePolicy(
  source: PolicySource,
  { mode = 'enforce', unclassified }: Partial<CompatibilityPolicy> = {},
): ReportedPolicy {
  return {
    source,
    mode,
    unclassified: unclassified ?? (mode === 'warn' ? 'warn' : 'error'),
  };
}
