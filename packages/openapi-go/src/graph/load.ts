import type * as CoreDevkit from '@hao-nx-toolkit/openapi/devkit';

// The plugin entry remains loadable so the init generator can report a missing
// Core installation even if the adapter was already registered in nx.json.
export function getCoreDevkit(): typeof CoreDevkit {
  const id = '@hao-nx-toolkit/openapi/devkit';
  try {
    require.resolve(id);
  } catch (cause) {
    throw new Error(
      'OpenAPI Go requires @hao-nx-toolkit/openapi. Run pnpm nx add @hao-nx-toolkit/openapi.',
      { cause },
    );
  }
  return require(id);
}

export function getGeneratedProjectConfig() {
  return import('../config/project.js');
}
