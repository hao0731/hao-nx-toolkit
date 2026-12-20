import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { toolVersions } from './versions';

export type AsyncApiTool = keyof typeof toolVersions;

export function resolveAsyncApiTool(workspaceRoot: string, name: AsyncApiTool) {
  const root = resolve(workspaceRoot);
  const packageRoot = join(root, 'node_modules', name);
  let manifest: { version?: string; bin?: string | Record<string, string> };
  try {
    manifest = JSON.parse(
      readFileSync(join(packageRoot, 'package.json'), 'utf8'),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new Error(
      `Missing ${name}@${toolVersions[name]} in this workspace. Run nx generate @hao-nx-toolkit/asyncapi:init${name === '@asyncapi/modelina' ? ' --models' : ''} and install dependencies.`,
      { cause: error },
    );
  }
  if (manifest.version !== toolVersions[name]) {
    throw new Error(
      `Found ${name}@${manifest.version}; expected ${toolVersions[name]}. Install the exact version in this workspace.`,
    );
  }
  return {
    version: manifest.version,
    load: () => createRequire(join(root, 'package.json'))(name),
    bin: (command: string) => {
      const entry =
        typeof manifest.bin === 'string'
          ? manifest.bin
          : manifest.bin?.[command];
      if (!entry)
        throw new Error(
          `Missing ${command} entry in ${name}'s bin configuration.`,
        );
      return join(packageRoot, entry);
    },
  };
}
