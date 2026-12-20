import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { endianness } from 'node:os';
import { basename, dirname, join } from 'node:path';

function digest(path: string): string {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
    return 'missing';
  }
}

// Buf's pinned npm launcher resolves a platform package with a downloaded
// binary as its fallback. Hash the same files without executing the tool.
function toolFiles(root: string): string[] {
  const manifest = join(root, 'node_modules/@bufbuild/buf/package.json');
  const buf = dirname(manifest);
  const loader = createRequire(manifest);
  const platform = process.platform;
  const arch =
    platform === 'linux' && process.arch === 'arm64'
      ? 'aarch64'
      : platform === 'linux' && process.arch === 'arm'
        ? 'armv7'
        : process.arch;
  const binary = platform === 'win32' ? 'bin/buf.exe' : 'bin/buf';
  const pkg = `@bufbuild/buf-${platform}-${arch}`;
  let path: string;
  try {
    path = loader.resolve(`${pkg}/${binary}`);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND')
      throw cause;
    path = join(buf, `downloaded-${pkg.replace('/', '-')}-${basename(binary)}`);
  }
  const manifestDigest = digest(manifest);
  const launcher =
    manifestDigest === 'missing'
      ? 'bin/buf'
      : (JSON.parse(readFileSync(manifest, 'utf8')).bin?.buf ?? 'bin/buf');
  return [manifest, join(buf, launcher), path];
}

export function bufCacheIdentity(root: string, contractRoot: string): string {
  return JSON.stringify([
    process.version,
    process.platform,
    process.arch,
    endianness(),
    ...toolFiles(root).map(digest),
    digest(join(root, contractRoot, 'buf.yaml')),
    digest(join(root, contractRoot, 'buf.lock')),
  ]);
}
