import { execFileSync } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import { goPlugins } from '../config/template';

export function findLocalGenerator(workspace: string, program: string): string {
  const windows = process.platform === 'win32';
  for (const entry of (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)) {
    const path = resolve(
      workspace,
      entry,
      program +
        (windows && !program.toLowerCase().endsWith('.exe') ? '.exe' : ''),
    );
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
  program: string,
  executable: string,
  cwd: string,
) {
  // grpc-java exposes the protoc plugin protocol only. Hash the selected
  // executable in codegenIdentity and use the pinned distribution.
  if (program !== 'protoc' && !Object.hasOwn(goPlugins, program)) return;
  const output = execFileSync(executable, ['--version'], {
    cwd,
    encoding: 'utf8',
    timeout: 10_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const version =
    program === 'protoc'
      ? '35.1'
      : goPlugins[program as keyof typeof goPlugins];
  const banners = [program === 'protoc' ? 'libprotoc' : program];
  // Go plugins can report the executable basename, including the Windows suffix.
  if (program !== 'protoc' && executable.toLowerCase().endsWith('.exe')) {
    banners.push(program + '.exe');
  }
  if (
    !banners.some(
      (banner) =>
        output === `${banner} v${version}` || output === `${banner} ${version}`,
    )
  ) {
    throw new Error(
      `Expected ${program} ${version}, but "${executable}" reported "${output}".`,
    );
  }
  return output;
}
