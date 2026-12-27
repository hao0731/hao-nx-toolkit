import { isObject, readPolicy } from '../config/breaking-policy';
import type { Report } from '../executors/compatibility';
import type { historicalInventory, HistoricalProject } from './inventory';

function historicalMode(value: unknown, label: string) {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new Error(`${label} must be an object.`);
  return readPolicy(value.policy, label)?.mode;
}

function resolveHistoricalPolicy(
  revision: string,
  project: string,
  historical: HistoricalProject,
  workspace: ReturnType<typeof historicalMode>,
): Required<Pick<Report, 'policy' | 'policyOrigin'>> {
  const mode = historicalMode(
    historical.breaking,
    `Historical project "${project}" metadata.protobuf.breaking`,
  );
  return {
    policy: { source: 'baseline', mode: mode ?? workspace ?? 'enforce' },
    policyOrigin: {
      revision,
      project,
      fields: {
        mode:
          mode !== undefined
            ? 'project'
            : workspace !== undefined
              ? 'workspace'
              : 'default',
      },
    },
  };
}

export function resolveHistoricalPolicies(
  revision: string,
  inventory: ReturnType<typeof historicalInventory>,
) {
  const workspaceModes = new Map(
    inventory.registrations.map((registration, index) => {
      if (
        typeof registration === 'string' ||
        registration.options === undefined
      )
        return [registration, undefined] as const;
      const label = `Historical Protobuf plugin registration ${index + 1} options`;
      if (!isObject(registration.options)) {
        throw new Error(`${label} must be an object.`);
      }
      return [
        registration,
        historicalMode(registration.options.breaking, label + '.breaking'),
      ] as const;
    }),
  );
  return new Map(
    [...inventory.projects].map(([name, project]) => {
      const registration = project.workspaceRegistration();
      const workspace =
        registration === undefined
          ? undefined
          : workspaceModes.get(registration);
      return [
        name,
        resolveHistoricalPolicy(revision, name, project, workspace),
      ];
    }),
  );
}
