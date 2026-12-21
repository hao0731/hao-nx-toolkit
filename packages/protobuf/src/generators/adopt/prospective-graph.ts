import { readNxJson, type Tree } from '@nx/devkit';
import { execFile } from 'node:child_process';
import {
  cp,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { protobufPlugin } from '../../config/plugin';
import { safePath } from '../../executors/contract';

const run = promisify(execFile);
const excluded = new Set(['.git', '.nx']);

export async function validateProspectivePeerGraph(
  tree: Tree,
  file: string,
  configuration: object,
  name: string,
): Promise<void> {
  const hasPeerPlugins = readNxJson(tree)?.plugins?.some(
    (entry) =>
      (typeof entry === 'string' ? entry : entry.plugin) !== protobufPlugin,
  );
  if (!hasPeerPlugins) return;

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
    await writeFile(safePath(root, file), JSON.stringify(configuration));
    await run(
      process.execPath,
      [resolve.resolve('nx/bin/nx.js'), 'show', 'project', name, '--json'],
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
  } catch {
    throw new Error(
      `Cannot adopt "${name}" because the prospective Nx graph failed. Check the project's inferred target settings and plugin order.`,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
