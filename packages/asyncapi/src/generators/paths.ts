import type { Tree } from '@nx/devkit';
import { lstatSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';

export function projectName(name: unknown, label?: string): string {
  if (
    typeof name !== 'string' ||
    !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)
  ) {
    throw new Error(
      (label ? label + ': ' : '') +
        'Provide an Nx project name such as "shipping-events".',
    );
  }
  return name;
}

export function relativePath(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    posix.isAbsolute(value) ||
    win32.isAbsolute(value) ||
    /[\\:]/.test(value) ||
    value.includes('\0')
  ) {
    throw new Error(`${label} must be a relative path inside its root.`);
  }
  const normalized = posix.normalize(value).replace(/\/$/, '');
  if (
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../')
  ) {
    throw new Error(`${label} must be a relative path inside its root.`);
  }
  return normalized;
}

export function checkLocation(
  tree: Pick<Tree, 'root' | 'isFile'>,
  path: string,
): void {
  const parts = path.split('/');
  for (let depth = 1; depth <= parts.length; depth++) {
    const part = parts.slice(0, depth).join('/');
    const stat = lstatSync(join(tree.root, part), { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
      throw new Error(
        `Cannot use symbolic link "${part}". Choose a path inside the workspace without links.`,
      );
    }
    if (part !== path && (tree.isFile(part) || stat?.isFile())) {
      throw new Error(`Directory "${part}" is an existing file.`);
    }
  }
}

export function validateContractFilePath(value: string): string {
  const path = relativePath(value, 'entry');
  if (!/\.(?:ya?ml|json)$/i.test(path)) {
    throw new Error('Choose a YAML or JSON AsyncAPI entry.');
  }
  return path;
}

export function assertBundleOutputPath(path: string): void {
  if (
    path.split('/').some((part) => /^(?:\.git|\.nx|node_modules)$/i.test(part))
  ) {
    throw new Error(
      `AsyncAPI bundle output "${path}" must be outside reserved directories.`,
    );
  }
}
