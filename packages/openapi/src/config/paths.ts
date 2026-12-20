import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, posix, relative, sep } from 'node:path';

const windowsDeviceName =
  /^(?:aux|con|nul|prn|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

export function normalizeRelativePath(value: unknown, label: string): string {
  const invalid = () =>
    new Error(
      `${label} must be a relative path inside its root. Use a child path such as "specs/openapi.yaml".`,
    );
  if (typeof value !== 'string' || !value.trim()) {
    throw invalid();
  }

  const portable = value.replaceAll('\\', '/');
  const parts = portable.split('/');
  if (
    portable.startsWith('/') ||
    parts.includes('..') ||
    /[<>:"|?*]/.test(portable) ||
    [...portable].some((character) => character.charCodeAt(0) < 32) ||
    parts.some(
      (part) =>
        (part !== '.' && /[. ]$/.test(part)) || windowsDeviceName.test(part),
    )
  ) {
    throw invalid();
  }

  const result = posix.normalize(portable).replace(/\/$/, '');
  if (result === '.') {
    throw invalid();
  }
  return result;
}

/** Validate existing components even when the requested output does not exist yet. */
export function resolveWorkspacePath(
  root: string,
  value: unknown,
  label: string,
): string {
  const path = normalizeRelativePath(value, label);
  const realRoot = realpathSync(root);
  let current = realRoot;

  for (const part of path.split('/')) {
    current = join(current, part);
    try {
      // lstat distinguishes a missing path from a dangling symbolic link.
      if (!lstatSync(current).isSymbolicLink()) continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }

    const destination = realpathSync(current);
    const within = relative(realRoot, destination);
    if (
      !within ||
      within === '..' ||
      within.startsWith(`..${sep}`) ||
      isAbsolute(within)
    ) {
      throw new Error(
        `${label} points outside its permitted child paths: "${path}". Use a path inside "${root}".`,
      );
    }
  }

  return join(root, path);
}

export function assertBundleOutputPath(path: string, label: string): void {
  // Nx 23.2 can match unrelated files for a leading bang and skip files
  // whose paths contain literal parentheses.
  if (path.startsWith('!') || /[()]/.test(path)) {
    throw new Error(
      `${label} "${path}" cannot be safely cached on Nx 23.2. Choose a workspace-relative bundleDirectory that does not start with "!" or contain parentheses.`,
    );
  }
}

export function normalizeBundleDirectory(
  value: unknown,
  label: string,
): string {
  const path = normalizeRelativePath(value, label);
  assertBundleOutputPath(path, label);
  return path;
}

export const defaultBundleDirectory = 'dist/contracts';

export function resolveBundleOutput(
  projectName: string,
  bundleDirectory = defaultBundleDirectory,
): string {
  const nameBytes = Buffer.from(projectName);
  if (!projectName.trim() || nameBytes.toString() !== projectName) {
    throw new Error(
      'Bundle output requires a nonblank project name in valid Unicode.',
    );
  }

  // The encoded namespace is disjoint from readable names, including on
  // case-insensitive filesystems and for scoped or reserved Windows names.
  const portable =
    /^[a-z0-9][a-z0-9._-]*$/.test(projectName) &&
    !projectName.endsWith('.') &&
    !windowsDeviceName.test(projectName);
  const directory = portable ? projectName : `~${nameBytes.toString('hex')}`;

  return posix.join(
    normalizeBundleDirectory(bundleDirectory, 'bundleDirectory'),
    directory,
    'openapi.yaml',
  );
}
