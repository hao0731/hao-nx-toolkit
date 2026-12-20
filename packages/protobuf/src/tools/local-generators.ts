import { execFileSync } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import { goPlugins } from '../config/template';

export function findLocalGenerator(workspace: string, program: string): string {
  const windows = process.platform === 'win32';
  for (const entry of (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)) {
    const path = resolve(workspace, entry, program + (windows ? '.exe' : ''));
    try {
      accessSync(path, windows ? constants.F_OK : constants.X_OK);
      if (statSync(path).isFile()) return realpathSync(path);
    } catch {
      // Try the next PATH entry.
    }
  }
  throw new Error(
    `${program} is missing from PATH. Install the pinned local Protobuf tools.`,
  );
}

export function checkLocalGenerator(
  program: keyof typeof goPlugins,
  executable: string,
  cwd: string,
) {
  const output = execFileSync(executable, ['--version'], {
    cwd,
    encoding: 'utf8',
    timeout: 10_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const version = goPlugins[program];
  if (
    output !== `${program} v${version}` &&
    output !== `${program} ${version}`
  ) {
    throw new Error(
      `Expected ${program} ${version}, but "${executable}" reported "${output}".`,
    );
  }
}
