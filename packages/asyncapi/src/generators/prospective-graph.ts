import {
  type NxJsonConfiguration,
  type ProjectConfiguration,
  type Tree,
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
import {
  basename,
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  sep,
} from 'node:path';
import { promisify } from 'node:util';
import { asyncapiPlugin, matchesPluginManifest } from '../config/plugin';
import { isDiskWorkspace } from './output-preflight';
import { checkLocation } from './paths';

const run = promisify(execFile);

export async function validateProjectWrites<T>(
  tree: Tree,
  nx: NxJsonConfiguration,
  project: string,
  root: string,
  expectedTargets: ReadonlyArray<readonly [string, string]>,
  write: (candidate: Tree) => T,
): Promise<T> {
  if (
    !nx.plugins?.some(
      (plugin) =>
        (typeof plugin === 'string' ? plugin : plugin.plugin) !==
        asyncapiPlugin,
    ) ||
    !isDiskWorkspace(tree)
  ) {
    return write(tree);
  }
  return validateWrites(tree, write, async (files, candidate) => {
    const registration = nx.plugins?.find(
      (plugin) =>
        (typeof plugin === 'string' ? plugin : plugin.plugin) ===
        asyncapiPlugin,
    );
    const infer =
      registration &&
      ['project.json', 'package.json'].some((file) => {
        const manifest = posix.join(root, file);
        return (
          candidate.isFile(manifest) &&
          matchesPluginManifest(manifest, registration)
        );
      });
    await validateGraph(tree.root, files, {
      name: project,
      root,
      executors: infer ? expectedTargets : [],
    });
  });
}

type ProjectExpectation = {
  name: string;
  root: string;
  executors: ReadonlyArray<readonly [string, string]>;
  validate?: (project: ProjectConfiguration) => void;
};

export async function validateRegistrationWrites<T>(
  tree: Tree,
  write: (candidate: Tree) => T,
  expectation?: ProjectExpectation,
): Promise<T> {
  if (!isDiskWorkspace(tree)) return write(tree);
  return validateWrites(tree, write, (files) =>
    validateGraph(tree.root, files, expectation),
  );
}

async function validateWrites<T>(
  tree: Tree,
  write: (candidate: Tree) => T,
  validate: (
    files: Iterable<Parameters<Tree['write']>>,
    candidate: Tree,
  ) => Promise<void>,
): Promise<T> {
  const files = new Map<string, Parameters<Tree['write']>>();
  const candidate = Object.create(tree) as Tree;
  candidate.write = (...args) => {
    checkLocation(tree, args[0]);
    files.set(args[0], args);
  };
  function read(file: string): Buffer | null;
  function read(file: string, encoding: BufferEncoding): string | null;
  function read(file: string, encoding?: BufferEncoding) {
    const staged = files.get(file);
    if (!staged) return encoding ? tree.read(file, encoding) : tree.read(file);
    const bytes = Buffer.from(staged[1]);
    return encoding ? bytes.toString(encoding) : bytes;
  }
  candidate.read = read;
  candidate.exists = (file) => files.has(file) || tree.exists(file);
  candidate.isFile = (file) => files.has(file) || tree.isFile(file);
  const result = write(candidate);
  if (!files.size) return result;
  await validate(files.values(), candidate);
  for (const args of files.values()) tree.write(...args);
  return result;
}

async function validateGraph(
  workspace: string,
  files: Iterable<Parameters<Tree['write']>>,
  expectation?: ProjectExpectation,
): Promise<void> {
  const local = createRequire(join(workspace, 'package.json'));
  const cli = local.resolve('nx/bin/nx.js');
  const scratch = await mkdtemp(join(tmpdir(), 'asyncapi-project-graph-'));
  try {
    const temporaryPath = relative(
      await realpath(workspace),
      await realpath(scratch),
    );
    if (!isAbsolute(temporaryPath) && !temporaryPath.startsWith('..' + sep)) {
      throw new Error(
        'AsyncAPI project validation needs a temporary directory outside the workspace. Choose an external temporary directory and retry.',
      );
    }
    // Let the installed version of Nx check plugin layers in their real order.
    // Apply the complete candidate before computing the temporary graph.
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
    for (const [file, content] of files) {
      checkLocation({ root: scratch, isFile: () => false }, file);
      const destination = join(scratch, file);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, content);
    }
    try {
      const args = expectation
        ? ['show', 'project', expectation.name, '--json']
        : ['show', 'projects', '--json'];
      const { stdout } = await run(process.execPath, [cli, ...args], {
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
      if (expectation) {
        const actual = JSON.parse(stdout) as ProjectConfiguration;
        if (
          actual.name !== expectation.name ||
          actual.root !== expectation.root ||
          expectation.executors.some(
            ([target, executor]) =>
              actual.targets?.[target]?.executor !== executor,
          )
        )
          throw new Error(
            'The prospective project or executor does not match.',
          );
        expectation.validate?.(actual);
      }
    } catch {
      const subject = expectation ? `"${expectation.name}"` : 'AsyncAPI';
      throw new Error(
        `Cannot configure ${subject} because the prospective Nx project graph is invalid. Review the project's inferred targets, plugin order, and targetDefaults.`,
      );
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
