import type { ExecutorContext } from '@nx/devkit';
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { readBufWorkspace } from '../config/workspace';
import { relativePath } from '../generators/locations';
import { readBufVersion, resolveBuf } from '../tools/buf';

export function safePath(root: string, path: string): string {
  const relative = relativePath(path, 'Path');
  for (let part = relative; part !== '.'; part = posix.dirname(part)) {
    const existing = lstatSync(join(root, part), { throwIfNoEntry: false });
    if (existing?.isSymbolicLink()) {
      throw new Error(`Cannot use symbolic link "${part}".`);
    }
    if (part !== relative && existing && !existing.isDirectory()) {
      throw new Error(`Parent "${part}" must be a directory.`);
    }
  }
  return join(root, relative);
}

export function contractContext(context: ExecutorContext) {
  const name = context.projectName;
  const project = name && context.projectsConfigurations?.projects[name];
  if (!name || !project || project.root === '.') {
    throw new Error(
      'Select a Protobuf contract project below the workspace root.',
    );
  }
  const config: unknown = project.metadata?.protobuf?.config;
  if (config !== 'buf.yaml') {
    throw new Error(
      `Set metadata.protobuf.config to "buf.yaml" for "${name}".`,
    );
  }

  const projectRoot = relativePath(project.root, 'Contract root');
  const configPath = safePath(context.root, posix.join(projectRoot, config));
  const cwd = dirname(configPath);
  const { modulePath, hasDependencies } = readBufWorkspace(
    readFileSync(configPath, 'utf8'),
    configPath,
  );
  safePath(cwd, modulePath);
  const lock = safePath(cwd, 'buf.lock');
  if (
    hasDependencies &&
    !lstatSync(lock, { throwIfNoEntry: false })?.isFile()
  ) {
    throw new Error(
      `Missing ${lock}. Run buf dep update and review the lockfile before retrying.`,
    );
  }
  return { name, cwd, root: context.root };
}

export function runBuf(root: string, cwd: string, args: string[]): boolean {
  const buf = resolveBuf(root);
  readBufVersion(root);
  const result = spawnSync(
    buf.executable,
    [...buf.args, ...args, '--disable-symlinks'],
    {
      cwd,
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );
  if (result.error) throw result.error;
  if (result.signal)
    console.error(`Buf ${args[0]} terminated with ${result.signal}.`);
  return result.status === 0;
}
