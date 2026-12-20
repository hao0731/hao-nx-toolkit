import { execFileSync } from 'node:child_process';
import { normalizeRelativePath } from '../config';

export interface GitBaseline {
  sha: string;
  files: readonly string[];
  paths: readonly string[];
  read(path: string): Buffer | undefined;
}

function git(root: string, args: string[]): Buffer {
  return execFileSync('git', args, {
    cwd: root,
    env: {
      ...process.env,
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_OPTIONAL_LOCKS: '0',
    },
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function resolveGitBaseline(root: string, against: string): GitBaseline {
  let sha: string;
  try {
    sha = git(root, [
      'rev-parse',
      '--verify',
      '--end-of-options',
      `${against}^{commit}`,
    ])
      .toString()
      .trim();
  } catch (cause) {
    const error = cause as NodeJS.ErrnoException;
    if (error.code === 'ENOENT') {
      throw new Error(
        'Git is unavailable. Install Git or provide a baselineFile artifact.',
        { cause },
      );
    }

    let shallow = false;
    try {
      shallow =
        git(root, ['rev-parse', '--is-shallow-repository'])
          .toString()
          .trim() === 'true';
    } catch {
      // Preserve the original error when there is no usable repository.
    }
    throw new Error(
      `Cannot resolve Git baseline "${against}" to a commit${shallow ? ' in this shallow clone' : ''}. Run git fetch to retrieve the baseline and its history, check the ref, or provide a baselineFile artifact.`,
      { cause },
    );
  }
  const blobs = new Map<string, { mode: string; object: string }>();
  const entries = git(root, ['ls-tree', '-r', '-z', sha])
    .toString()
    .split('\0');
  for (const entry of entries) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const [mode, , object] = entry.slice(0, tab).split(' ');
    blobs.set(entry.slice(tab + 1), { mode, object });
  }

  return {
    sha,
    paths: [...blobs.keys()],
    files: [...blobs]
      .filter(([, { mode }]) => isRegularBlob(mode))
      .map(([path]) => path),
    read(value) {
      const path = normalizeRelativePath(value, 'Git baseline path');
      const blob = blobs.get(path);
      if (!blob) return undefined;
      if (!isRegularBlob(blob.mode)) {
        throw new Error(
          `Git baseline "${sha}" path "${path}" must be a regular tracked file. Provide a trusted baselineFile artifact.`,
        );
      }
      return git(root, ['cat-file', 'blob', blob.object]);
    },
  };
}

function isRegularBlob(mode: string): boolean {
  return mode === '100644' || mode === '100755';
}
