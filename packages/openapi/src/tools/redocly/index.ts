import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { satisfies } from 'semver';
import { resolveWorkspacePath } from '../../config';

export interface RedoclyInstallation {
  bin: string;
  version: string;
}

export function resolveRedocly(workspaceRoot: string): RedoclyInstallation {
  const directory = join(workspaceRoot, 'node_modules', '@redocly', 'cli');
  let manifest: { bin?: { redocly?: string }; version: string };
  try {
    manifest = JSON.parse(
      readFileSync(join(directory, 'package.json'), 'utf8'),
    );
  } catch (error) {
    throw new Error(
      `Cannot load @redocly/cli from "${directory}". Run pnpm nx g @hao-nx-toolkit/openapi:init and install workspace dependencies.`,
      { cause: error },
    );
  }
  if (
    typeof manifest?.version !== 'string' ||
    !satisfies(manifest.version, '^2.0.0')
  ) {
    throw new Error(
      `Workspace @redocly/cli version "${manifest?.version}" is unsupported. Install a compatible 2.x release, such as 2.97.0.`,
    );
  }
  return {
    bin: resolveWorkspacePath(
      directory,
      manifest.bin?.redocly,
      'Redocly CLI bin',
    ),
    version: manifest.version,
  };
}

export async function runRedocly(
  workspaceRoot: string,
  cwd: string,
  args: readonly string[],
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  const { bin } = resolveRedocly(workspaceRoot);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
      cwd,
      env: { ...process.env, DO_NOT_TRACK: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (data: Buffer) => process.stdout.write(data));
    child.stderr.on('data', (data: Buffer) => process.stderr.write(data));
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
}
