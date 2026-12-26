import { relativePath, validateContractFilePath } from '../generators/paths';

export interface AsyncApiContractMetadata {
  entry: string;
  ruleset?: string;
  breaking?: unknown;
}

export function parseAsyncApiContractMetadata(
  metadata: unknown,
  source = 'Project',
): AsyncApiContractMetadata {
  const settings = metadata as Partial<AsyncApiContractMetadata> | undefined;
  if (typeof settings?.entry !== 'string') {
    throw new Error(`${source} must declare metadata.asyncapi.entry.`);
  }
  if (settings.ruleset !== undefined && typeof settings.ruleset !== 'string') {
    throw new Error(
      `${source} metadata.asyncapi.ruleset must be a project-relative path.`,
    );
  }
  return {
    entry: validateContractFilePath(settings.entry),
    ...(settings.ruleset === undefined
      ? {}
      : { ruleset: relativePath(settings.ruleset, 'ruleset') }),
    // Preserve compatibility options for the executor to validate.
    ...(settings.breaking === undefined ? {} : { breaking: settings.breaking }),
  };
}
