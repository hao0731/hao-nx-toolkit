import {
  addProjectConfiguration,
  type NxJsonConfiguration,
  type ProjectConfiguration,
  type Tree,
  workspaceRoot,
} from '@nx/devkit';
import { execFile } from 'node:child_process';
import {
  cp,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { protobufPlugin } from '../config/plugin';
import { safePath } from '../executors/contract';

const run = promisify(execFile);
const excluded = new Set(['.git', '.nx']);

export function candidateProject(
  tree: Tree,
  name: string,
  project: ProjectConfiguration,
): Record<string, string | Buffer> {
  const files: Record<string, string | Buffer> = {};
  addProjectConfiguration(
    {
      ...tree,
      exists: tree.exists.bind(tree),
      write: (path, data) => {
        files[path] = data;
      },
    },
    name,
    project,
  );
  return files;
}

export function validateProspectivePeerGraph(
  tree: Tree,
  nx: NxJsonConfiguration,
  files: Record<string, string | Buffer>,
  name: string,
  root: string,
  validate?: (project: ProjectConfiguration) => void,
): Promise<void> | undefined {
  if (
    !nx.plugins?.some(
      (entry) =>
        (typeof entry === 'string' ? entry : entry.plugin) !== protobufPlugin,
    )
  )
    return;
  return replayGraph(tree, files, { name, root, validate });
}

type ProjectCheck = {
  name: string;
  root: string;
  validate?: (project: ProjectConfiguration) => void;
};

export async function validateProspectiveInitialization(
  tree: Tree,
  files: Record<string, string | Buffer>,
  project?: ProjectCheck,
): Promise<void> {
  if (tree.listChanges().length || !tree.isFile('package.json')) return;
  if ((await realpath(tree.root)) !== (await realpath(workspaceRoot))) return;
  await replayGraph(tree, files, project);
}

async function replayGraph(
  tree: Tree,
  files: Record<string, string | Buffer>,
  projectCheck?: ProjectCheck,
): Promise<void> {
  // Nx omits targets without executors from the current graph. Replay plugin
  // inference with the candidate manifest to see the actual merge order.
  const scratch = await mkdtemp(join(tmpdir(), 'protobuf-peer-graph-'));
  const root = join(scratch, 'workspace');
  const resolve = createRequire(join(tree.root, 'package.json'));
  try {
    const workspace = await realpath(tree.root);
    const scratchPath = await realpath(scratch);
    await cp(workspace, root, {
      recursive: true,
      verbatimSymlinks: true,
      filter: async (source, destination) => {
        if (source === workspace) return true;
        if (source === scratchPath) return false;
        if (basename(source) === 'node_modules') {
          await symlink(source, destination, 'junction');
          return false;
        }
        return !excluded.has(basename(source));
      },
    });
    for (const [file, data] of Object.entries(files)) {
      const destination = safePath(root, file);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, data);
    }
    const { stdout } = await run(
      process.execPath,
      [
        resolve.resolve('nx/bin/nx.js'),
        'show',
        ...(projectCheck ? ['project', projectCheck.name] : ['projects']),
        '--json',
      ],
      {
        cwd: root,
        timeout: 120_000,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          ...process.env,
          NX_WORKSPACE_ROOT_PATH: root,
          NX_DAEMON: 'false',
          NX_CACHE_PROJECT_GRAPH: 'false',
          NX_WORKSPACE_DATA_DIRECTORY: join(scratch, 'workspace-data'),
          NX_CACHE_DIRECTORY: join(scratch, 'cache'),
          NX_NO_CLOUD: 'true',
        },
      },
    );
    if (projectCheck) {
      const project: ProjectConfiguration = JSON.parse(stdout);
      if (
        project.name !== projectCheck.name ||
        project.root !== projectCheck.root
      )
        throw new Error('The generated project identity does not match.');
      projectCheck.validate?.(project);
    }
  } catch {
    throw new Error(
      `Cannot configure ${projectCheck ? `"${projectCheck.name}"` : 'Protobuf'} because the prospective Nx graph failed. Check the project's inferred target settings and plugin order.`,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
