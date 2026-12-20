import type { NxJsonConfiguration } from '@nx/devkit';
import {
  parseOpenApiPluginOptions,
  resolveBundleOutput,
  type OpenApiPluginOptions,
  type ResolvedOpenApiPluginOptions,
} from '../config';
import type { OpenApiContractDescriptor } from './contract';

const corePlugin = '@hao-nx-toolkit/openapi';

/** Resolve Core's options without loading its inference plugin or project graph. */
export function readOpenApiPluginOptions(
  nxJson: Pick<NxJsonConfiguration, 'plugins'>,
): ResolvedOpenApiPluginOptions {
  const entries = nxJson.plugins?.filter(
    (entry) =>
      (typeof entry === 'string' ? entry : entry.plugin) === corePlugin,
  );
  if (!entries?.length) {
    throw new Error(
      `The ${corePlugin} plugin is missing from nx.json. Run pnpm nx add ${corePlugin} or run its init generator if installed.`,
    );
  }
  if (entries.length !== 1) {
    throw new Error(
      `nx.json has multiple ${corePlugin} plugin registrations. Consolidate the options into one registration.`,
    );
  }
  const [entry] = entries;
  return parseOpenApiPluginOptions(
    typeof entry === 'string' ? undefined : entry.options,
  );
}

/** Compute the same target name and output during Core and adapter inference. */
export function resolveOpenApiBundle(
  projectName: string,
  options?: OpenApiPluginOptions,
): OpenApiContractDescriptor['bundle'] {
  const { bundleTargetName, bundleDirectory } =
    parseOpenApiPluginOptions(options);
  return {
    target: bundleTargetName,
    output: resolveBundleOutput(projectName, bundleDirectory),
  };
}
