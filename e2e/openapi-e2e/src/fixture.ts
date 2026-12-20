import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';

export const core = '@hao-nx-toolkit/openapi';
export const timeout = 240_000;
export const nxVersion = process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0';
const exec = promisify(execFile);

export function commandEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('NX_') || key === 'NODE_PATH') delete env[key];
  }
  return {
    ...env,
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    NX_NO_CLOUD: 'true',
    FORCE_COLOR: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
}

export async function run(
  cwd: string,
  env: NodeJS.ProcessEnv,
  program: string,
  args: string[],
) {
  try {
    const { stdout, stderr } = await exec(program, args, {
      cwd,
      env,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { code: 0, stdout, message: stdout + stderr };
  } catch (error) {
    const failure = error as Error & {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    if (typeof failure.code !== 'number') throw error;
    return {
      code: failure.code,
      stdout: failure.stdout ?? '',
      message: [
        `${program} ${args.join(' ')} failed in ${cwd}`,
        failure.stdout,
        failure.stderr,
      ].join('\n'),
    };
  }
}

export async function success(
  cwd: string,
  env: NodeJS.ProcessEnv,
  program: string,
  args: string[],
) {
  const result = await run(cwd, env, program, args);
  expect(result.code, result.message).toBe(0);
  return result.stdout.trim();
}

export function write(root: string, file: string, data: string | Buffer) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

export function json(root: string, file: string, data: unknown) {
  write(root, file, JSON.stringify(data, null, 2) + '\n');
}

export function read<T>(root: string, file: string): T {
  return JSON.parse(readFileSync(join(root, file), 'utf8'));
}

export async function packageManager(
  cwd: string,
  env: NodeJS.ProcessEnv,
  name: 'pnpm' | 'npm',
  args: string[],
) {
  if (process.platform !== 'win32') return success(cwd, env, name, args);
  // Node installed by setup-node ships npm alongside node.exe. pnpm runs the
  // outer Nx command and exposes its CLI entry through npm_execpath.
  const cli =
    name === 'npm'
      ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
      : process.env.npm_execpath;
  if (!cli || !existsSync(cli))
    throw new Error(`Cannot locate the ${name} JavaScript CLI for Windows.`);
  return success(cwd, env, process.execPath, [cli, ...args]);
}

export function findExecutable(name: string, env: NodeJS.ProcessEnv) {
  const file = process.platform === 'win32' ? `${name}.exe` : name;
  const path = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  const executable = path.map((dir) => join(dir, file)).find(existsSync);
  if (!executable) throw new Error(`Install ${name} and add it to PATH.`);
  return executable;
}

export function nxEntry(workspace: string) {
  const requireLocal = createRequire(join(workspace, 'package.json'));
  const manifest = requireLocal.resolve('nx/package.json');
  expect(manifest).toContain(join(workspace, 'node_modules'));
  const { version, bin } = read<{ version: string; bin: { nx: string } }>(
    dirname(manifest),
    'package.json',
  );
  expect(version).toBe(nxVersion);
  return join(dirname(manifest), bin.nx);
}

export async function withCoreRegistry(
  publication: Buffer,
  manifest: { name: string; version: string },
  use: (registry: string) => Promise<void>,
) {
  const server = createServer((request, response) => {
    const route = decodeURIComponent(request.url?.split('?')[0] ?? '');
    if (route === `/${core}`) {
      const version = manifest.version;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          name: core,
          'dist-tags': { latest: version },
          versions: {
            [version]: {
              ...manifest,
              dist: { tarball: `${origin}/openapi.tgz` },
            },
          },
        }),
      );
    } else if (route === '/openapi.tgz') {
      response.setHeader('content-type', 'application/octet-stream');
      response.end(publication);
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Fixture registry did not bind to IPv4 loopback.');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    await use(origin);
  } finally {
    const closed = new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    server.closeAllConnections();
    await closed;
  }
}
