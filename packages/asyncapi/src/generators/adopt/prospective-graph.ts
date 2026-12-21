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
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { checkLocation } from '../paths';

const run = promisify(execFile);

export async function validateProspectiveAdoption(
  workspace: string,
  file: string,
  configuration: object,
  project: string,
): Promise<void> {
  const local = createRequire(join(workspace, 'package.json'));
  const cli = local.resolve('nx/bin/nx.js');
  const scratch = await mkdtemp(join(tmpdir(), 'asyncapi-adopt-graph-'));
  try {
    const temporaryPath = relative(
      await realpath(workspace),
      await realpath(scratch),
    );
    if (!isAbsolute(temporaryPath) && !temporaryPath.startsWith('..' + sep)) {
      throw new Error(
        'AsyncAPI adoption needs a temporary directory outside the workspace. Choose an external temporary directory and retry.',
      );
    }
    // Let the installed version of Nx check plugin layers in their real order.
    // Only the temporary manifest receives the proposed metadata.
    await cp(workspace, scratch, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (path) =>
        !['.git', '.nx', 'node_modules'].includes(basename(path)),
    });
    await symlink(
      join(workspace, 'node_modules'),
      join(scratch, 'node_modules'),
      'junction',
    );
    checkLocation({ root: scratch, isFile: () => false }, file);
    await writeFile(join(scratch, file), JSON.stringify(configuration));
    try {
      await run(process.execPath, [cli, 'show', 'project', project, '--json'], {
        cwd: scratch,
        env: {
          ...process.env,
          NX_WORKSPACE_ROOT_PATH: scratch,
          NX_DAEMON: 'false',
          NX_NO_CLOUD: 'true',
          NX_CACHE_PROJECT_GRAPH: 'false',
          NX_WORKSPACE_DATA_DIRECTORY: join(scratch, '.nx', 'workspace-data'),
          NX_CACHE_DIRECTORY: join(scratch, '.nx', 'cache'),
        },
        maxBuffer: 2 * 1024 * 1024,
        timeout: 60_000,
      });
    } catch {
      throw new Error(
        `Cannot adopt "${project}" because the prospective Nx project graph is invalid. Review the project's inferred targets, plugin order, and targetDefaults.`,
      );
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
