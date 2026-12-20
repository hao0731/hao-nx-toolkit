import type { ProjectConfiguration } from '@nx/devkit';

export interface ConsumerConnection {
  generated: string;
  target: string;
  codegen: string;
  output: string;
  ownsDependency: boolean;
  ownsInput: boolean;
}

export function readConnections(
  config: ProjectConfiguration,
): ConsumerConnection[] {
  const records: unknown = config.metadata?.openapiGoConnections;
  if (records === undefined) return [];
  if (
    !Array.isArray(records) ||
    records.some(
      (record) =>
        !record ||
        ['generated', 'target', 'codegen', 'output'].some(
          (key) => typeof record[key] !== 'string',
        ) ||
        typeof record.ownsDependency !== 'boolean' ||
        typeof record.ownsInput !== 'boolean',
    )
  ) {
    throw new Error(
      'Invalid metadata.openapiGoConnections. Review the consumer dependsOn and inputs before repairing its connection metadata.',
    );
  }
  return records;
}
