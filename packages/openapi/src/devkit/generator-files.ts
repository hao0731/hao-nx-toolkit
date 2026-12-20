import type { Tree } from '@nx/devkit';
import ignore, { type Ignore } from 'ignore';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { normalizeRelativePath } from '../config';

const reserved = ignore({ ignorecase: false }).add([
  '**/node_modules',
  '**/.git',
  '**/.nx/cache',
  '**/.nx/workspace-data',
  '**/.yarn/cache',
]);

function readOptionalFile(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES') return '';
    throw error;
  }
}

function configuredGitExcludes(contents: string): string | undefined {
  let core = false;
  for (const line of contents.split(/\r?\n/)) {
    const section = /^\s*\[([^\]]+)\]/.exec(line);
    if (section) {
      core = section[1].trim().toLowerCase() === 'core';
      continue;
    }
    if (!core) continue;
    const setting = /^\s*excludesfile\s*=\s*(?:"([^"]+)"|([^#;]+))/i.exec(line);
    const path = (setting?.[1] ?? setting?.[2])?.trim();
    if (path) return path;
  }
  return undefined;
}

function globalGitIgnore(root: string): string | undefined {
  if (!existsSync(root)) return undefined;
  const home = homedir();
  const directory = join(
    process.env.XDG_CONFIG_HOME || join(home, '.config'),
    'git',
  );
  // Nx's walker reads the user configuration without requiring Git on PATH.
  for (const config of [join(home, '.gitconfig'), join(directory, 'config')]) {
    const path = configuredGitExcludes(readOptionalFile(config));
    if (path) return resolve(root, path.replace(/^~(?=[/\\])/, home));
  }
  return join(directory, 'ignore');
}

function gitRepositoryExclusions(tree: Tree): string {
  if (!tree.isFile('.git')) return tree.read('.git/info/exclude', 'utf8') ?? '';

  // Linked worktrees use the shared repository's info/exclude file.
  const locator = /^gitdir: (.+)$/m.exec(tree.read('.git', 'utf8') ?? '')?.[1];
  if (!locator) return '';
  const gitDirectory = resolve(tree.root, locator.trim());
  const commonDirectory = readOptionalFile(join(gitDirectory, 'commondir'));
  return readOptionalFile(
    resolve(gitDirectory, commonDirectory.trim(), 'info/exclude'),
  );
}

function parentDirectories(path: string): string[] {
  const directories = ['.'];
  const parts = path.replace(/\/$/, '').split('/').slice(0, -1);
  for (const part of parts) {
    directories.push(posix.join(directories.at(-1) ?? '.', part));
  }
  return directories;
}

/** Preflight workspace-relative files that Nx must see after a generator writes them. */
export function assertGeneratorFilesVisible(
  tree: Tree,
  paths: Iterable<string>,
): void {
  const requested = [...new Set(paths)];
  if (!requested.length) return;

  const rules = new Map<string, Ignore>();
  const gitExclude = '.git/info/exclude';
  const globalIgnore = globalGitIgnore(tree.root);
  const rule = (file: string): Ignore => {
    let matcher = rules.get(file);
    if (!matcher) {
      const contents =
        file === gitExclude
          ? gitRepositoryExclusions(tree)
          : file === globalIgnore
            ? readOptionalFile(globalIgnore)
            : (tree.read(file, 'utf8') ?? '');
      matcher = ignore({ ignorecase: false }).add(contents);
      rules.set(file, matcher);
    }
    return matcher;
  };

  function ignoreSource(candidate: string): string | undefined {
    if (reserved.ignores(candidate)) return 'Nx reserved directories';
    const directories = parentDirectories(candidate).reverse();
    const scoped = ['.nxignore', '.gitignore'].flatMap((basename) =>
      directories.map(
        (directory) => [directory, posix.join(directory, basename)] as const,
      ),
    );
    // Nx checks its own patterns first, then Git patterns and lower-priority excludes.
    for (const [directory, file] of [
      ...scoped,
      ['.', gitExclude],
      ...(globalIgnore ? [['.', globalIgnore] as const] : []),
    ]) {
      const relative =
        directory === '.' ? candidate : candidate.slice(directory.length + 1);
      const result = rule(file).test(relative);
      if (result.ignored) return file;
      if (result.unignored) return undefined;
    }
    return undefined;
  }

  for (const requestedPath of requested) {
    const path = normalizeRelativePath(requestedPath, 'Generator file');
    // A nested negation cannot make an excluded parent traversable.
    const probes = [
      ...parentDirectories(path)
        .slice(1)
        .map((directory) => directory + '/'),
      path,
    ];
    for (const candidate of probes) {
      const ignoredBy = ignoreSource(candidate);
      if (ignoredBy) {
        throw new Error(
          `Cannot write "${path}" because it is ignored by Nx (${ignoredBy}). Update the ignore rules to include this file or choose another directory.`,
        );
      }
    }
  }
}
