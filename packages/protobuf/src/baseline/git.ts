import { execFileSync } from 'node:child_process';
import { relativePath } from '../generators/locations';

function git(root: string, args: string[]) {
  return execFileSync('git', args, {
    cwd: root,
    timeout: 30_000,
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_OPTIONAL_LOCKS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function gitRevision(root: string, ref = 'HEAD') {
  return git(root, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    ref + '^{commit}',
  ])
    .toString()
    .trim();
}

export function tryGitRevision(root: string) {
  try {
    return gitRevision(root);
  } catch {
    return 'uncommitted';
  }
}

export function resolveGitSnapshot(root: string, ref: string) {
  let sha: string;
  try {
    sha = gitRevision(root, ref);
  } catch (cause) {
    let shallow = false;
    try {
      shallow =
        git(root, ['rev-parse', '--is-shallow-repository'])
          .toString()
          .trim() === 'true';
    } catch {
      /* The original Git failure is retained as the cause. */
    }
    throw new Error(
      `Cannot resolve Git baseline "${ref}"${shallow ? ' in this shallow clone' : ''}. Install Git if needed, run git fetch to retrieve the baseline, or supply baselineFile.`,
      { cause },
    );
  }
  const blobs = new Map<string, { mode: string; id: string }>();
  for (const row of git(root, ['ls-tree', '-r', '-z', sha])
    .toString()
    .split('\0')
    .filter(Boolean)) {
    const tab = row.indexOf('\t');
    const [mode, , id] = row.slice(0, tab).split(' ');
    blobs.set(row.slice(tab + 1), { mode, id });
  }
  return {
    sha,
    paths: [...blobs.keys()],
    read(path: string) {
      const blob = blobs.get(relativePath(path, 'Historical path'));
      if (!blob)
        throw new Error(
          `Missing tracked "${path}" at "${sha}". Fetch the complete history or provide a trusted baselineFile.`,
        );
      if (blob.mode !== '100644' && blob.mode !== '100755') {
        throw new Error(
          `Historical "${path}" must be a regular tracked file. Use a trusted baselineFile.`,
        );
      }
      return git(root, ['cat-file', 'blob', blob.id]);
    },
  };
}
export type Snapshot = ReturnType<typeof resolveGitSnapshot>;
