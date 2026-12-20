import { parseBreakingOptions, type BreakingOptions } from './breaking';
import { normalizeRelativePath } from './paths';
import { readObject, readStringList, validateKeys } from './values';

export interface OpenApiContractMetadata {
  entry: string;
  redoclyConfig?: string;
  additionalInputs?: string[];
  breaking?: BreakingOptions;
}

export type ResolvedOpenApiContractMetadata = Required<OpenApiContractMetadata>;

export function parseOpenApiContractMetadata(
  value: unknown,
  source = 'project.json',
): ResolvedOpenApiContractMetadata {
  const label = `${source} metadata.openapi`;
  const metadata = readObject(value, label);
  validateKeys(
    metadata,
    ['entry', 'redoclyConfig', 'additionalInputs', 'breaking'],
    label,
  );
  const entry = normalizeRelativePath(metadata.entry, `${label}.entry`);
  if (!/\.(?:ya?ml|json)$/i.test(entry)) {
    throw new Error(`${label}.entry must be a YAML or JSON file.`);
  }

  return {
    entry,
    redoclyConfig:
      metadata.redoclyConfig === undefined
        ? 'redocly.yaml'
        : normalizeRelativePath(
            metadata.redoclyConfig,
            `${label}.redoclyConfig`,
          ),
    additionalInputs: readStringList(
      metadata.additionalInputs,
      `${label}.additionalInputs`,
    ),
    breaking: parseBreakingOptions(metadata.breaking, `${label}.breaking`),
  };
}
