import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { toolVersions } from './versions';

const packageName = '@bufbuild/buf';

export function resolveBuf(root: string): {
  executable: string;
  args: string[];
  version: string;
} {
  const version = toolVersions[packageName];
  let manifest: { version: string; bin: { buf?: string } };
  let launcher: string;
  try {
    const manifestPath = join(
      root,
      'node_modules',
      packageName,
      'package.json',
    );
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (!manifest.bin?.buf)
      throw new Error('Buf launcher is absent from package metadata.');
    launcher = join(dirname(manifestPath), manifest.bin.buf);
  } catch (cause) {
    throw new Error(
      `Buf ${version} is unavailable. Run nx generate @hao-nx-toolkit/protobuf:init and install workspace dependencies.`,
      { cause },
    );
  }
  if (manifest.version !== version) {
    throw new Error(
      `Expected Buf ${version}, found package version ${manifest.version}. Reinstall the pinned workspace dependency.`,
    );
  }
  return { executable: process.execPath, args: [launcher], version };
}

export function readBufVersion(root: string): string {
  const buf = resolveBuf(root);
  const actual = execFileSync(buf.executable, [...buf.args, '--version'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (actual !== buf.version) {
    throw new Error(
      `Expected Buf ${buf.version}, but the executable reported ${actual}.`,
    );
  }
  return actual;
}
