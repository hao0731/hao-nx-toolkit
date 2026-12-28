import type { CompatibilityPolicy } from './compare';
import {
  completePolicy,
  readPolicyFields,
  readPolicySelection,
  type PolicyOrigin,
} from './compatibility-policy';
import type { checkHistory } from './policy';
import { parseAsyncApiPluginOptions } from '../config/plugin';

function historicalFields(value: unknown): Partial<CompatibilityPolicy> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('AsyncAPI breaking configuration must be an object.');
  const settings = value as { policy?: unknown };
  return readPolicyFields(readPolicySelection(settings.policy));
}

export function historicalBreakingPolicy({
  git,
  registration,
  breakingSettings,
}: ReturnType<typeof checkHistory>) {
  let workspace: Partial<CompatibilityPolicy>;
  try {
    workspace = historicalFields(
      typeof registration === 'object'
        ? parseAsyncApiPluginOptions(registration.options).breaking
        : undefined,
    );
  } catch (cause) {
    throw new Error(
      `Invalid historical AsyncAPI workspace policy at ${git.sha}: ${String(cause)}`,
      { cause },
    );
  }
  const projects = new Map<string, Partial<CompatibilityPolicy>>();
  for (const [name, { legacy, nested }] of breakingSettings) {
    try {
      if (legacy.length > 1)
        throw new Error('Duplicate legacy breaking settings.');
      projects.set(name, {
        ...historicalFields(legacy[0]),
        ...historicalFields(nested),
      });
    } catch (cause) {
      throw new Error(
        `Invalid historical AsyncAPI policy for "${name}" at ${git.sha}: ${String(cause)}`,
        { cause },
      );
    }
  }

  return (name?: string) => {
    const project = name === undefined ? undefined : projects.get(name);
    const isNew = name !== undefined && project === undefined;
    const projectFields = project ?? {};
    const workspaceFields = isNew ? {} : workspace;
    const fieldOrigin = (field: keyof CompatibilityPolicy) =>
      projectFields[field] !== undefined
        ? 'project'
        : workspaceFields[field] !== undefined
          ? 'workspace'
          : 'default';
    const policyOrigin: PolicyOrigin = {
      revision: git.sha,
      ...(project && { project: name }),
      fields: {
        mode: fieldOrigin('mode'),
        unclassified: fieldOrigin('unclassified'),
      },
      ...(isNew && { reason: 'new-project' }),
    };
    return {
      policy: completePolicy('baseline', {
        ...workspaceFields,
        ...projectFields,
      }),
      policyOrigin,
    };
  };
}
