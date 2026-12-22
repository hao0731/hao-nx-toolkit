import type { NxJsonConfiguration } from '@nx/devkit';

import { graphErrorPolicy } from '../diagnostics/graph';

export interface OpenApiGoPluginOptions {
  onGraphError?: 'throw' | 'report';
  codegenTargetName?: string;
  checkGeneratedTargetName?: string;
}

const plugin = '@hao-nx-toolkit/openapi-go';
const optionName = (key: string) => `nx.json ${plugin} options.${key}`;

export function parseOpenApiGoPluginOptions(
  options?: unknown,
): Required<OpenApiGoPluginOptions> {
  if (
    options !== undefined &&
    (!options || typeof options !== 'object' || Array.isArray(options))
  ) {
    throw new Error(`nx.json ${plugin} options must be an object.`);
  }
  const raw = (options ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (
      key !== 'codegenTargetName' &&
      key !== 'checkGeneratedTargetName' &&
      key !== 'onGraphError'
    ) {
      throw new Error(
        `Unknown ${optionName(key)}. Remove the option or correct its name.`,
      );
    }
  }
  function targetName(key: keyof OpenApiGoPluginOptions, fallback: string) {
    const value = raw[key];
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^[\w][\w.-]*$/.test(value)) {
      throw new Error(`${optionName(key)} must be a valid Nx target name.`);
    }
    return value;
  }
  const codegenTargetName = targetName('codegenTargetName', 'codegen');
  const checkGeneratedTargetName = targetName(
    'checkGeneratedTargetName',
    'check-generated',
  );
  if (codegenTargetName === checkGeneratedTargetName) {
    throw new Error(
      `nx.json ${plugin} requires distinct codegenTargetName and checkGeneratedTargetName values.`,
    );
  }
  return {
    codegenTargetName,
    checkGeneratedTargetName,
    onGraphError: graphErrorPolicy(raw.onGraphError),
  };
}

export function readOpenApiGoPluginOptions(
  nxJson: Pick<NxJsonConfiguration, 'plugins'> = {},
  { allowUnregistered = false } = {},
): Required<OpenApiGoPluginOptions> {
  const registrations = nxJson.plugins?.filter(
    (registration) =>
      (typeof registration === 'string'
        ? registration
        : registration.plugin) === plugin,
  );
  if (!registrations?.length) {
    if (allowUnregistered) return parseOpenApiGoPluginOptions();
    throw new Error(
      `The ${plugin} plugin is missing from nx.json. Run its init generator.`,
    );
  }
  if (registrations.length !== 1) {
    throw new Error(
      `nx.json has multiple ${plugin} registrations. Consolidate them into one.`,
    );
  }
  const [registration] = registrations;
  return parseOpenApiGoPluginOptions(
    typeof registration === 'string' ? undefined : registration.options,
  );
}
