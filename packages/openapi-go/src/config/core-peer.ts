import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { satisfies } from 'semver';

const core = '@hao-nx-toolkit/openapi';

export function resolveCorePeer(workspaceRoot: string): string {
  // Resolve the consumer's installation rather than Nx's fallback workspace lookup.
  const manifest = join(workspaceRoot, 'node_modules', core, 'package.json');
  let version: unknown;
  try {
    version = JSON.parse(readFileSync(manifest, 'utf-8')).version;
  } catch (error) {
    throw new Error(
      `OpenAPI Go requires ${core}. Run pnpm nx add ${core}, then rerun OpenAPI Go init.`,
      { cause: error },
    );
  }

  const adapter = JSON.parse(
    readFileSync(join(__dirname, '../../package.json'), 'utf-8'),
  ) as {
    version: string;
    peerDependencies: Record<string, string>;
  };
  const declared = adapter.peerDependencies[core];
  const range = declared === 'workspace:^' ? `^${adapter.version}` : declared;
  if (typeof version !== 'string' || !satisfies(version, range)) {
    throw new Error(
      `OpenAPI Go found incompatible Core ${String(version)} and requires ${range}. Run pnpm nx add ${core}@"${range}", then rerun OpenAPI Go init.`,
    );
  }
  return version;
}
