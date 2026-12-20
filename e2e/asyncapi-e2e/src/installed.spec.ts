import { execa } from 'execa';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';

const plugins = ['asyncapi'];
const nxVersion = process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0';
const repository = join(import.meta.dirname, '../../..');

it.each(['registry', 'tarball'])(
  'installs AsyncAPI in a separate workspace via %s',
  async (installation) => {
    const workspace = await realpath(
      await mkdtemp(join(tmpdir(), 'toolkit-contracts-')),
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !name.startsWith('NX_') && name !== 'NODE_PATH',
      ),
    );
    Object.assign(env, {
      NX_DAEMON: 'false',
      NX_ISOLATE_PLUGINS: 'false',
      NX_NO_CLOUD: 'true',
    });
    const run = (program: string, args: string[], cwd = workspace) =>
      execa(program, args, { cwd, env, extendEnv: false, timeout: 120_000 });
    const scope = '@hao-nx-toolkit/';
    try {
      const dependencies: Record<string, string> = { nx: nxVersion };
      const archive = join(workspace, 'asyncapi.tgz');
      for (const plugin of plugins) {
        await run(
          'pnpm',
          ['pack', '--out', archive],
          join(repository, 'packages', plugin),
        );
        if (installation === 'tarball')
          dependencies[scope + plugin] = 'file:./asyncapi.tgz';
      }
      const manifest = join(workspace, 'package.json');
      await writeFile(
        manifest,
        JSON.stringify({
          name: 'toolkit-contracts-fixture',
          private: true,
          devDependencies: dependencies,
        }),
      );
      const nxJson = join(workspace, 'nx.json');
      await writeFile(
        nxJson,
        JSON.stringify({ analytics: false, neverConnectToCloud: true }),
      );
      const fixture = join(workspace, 'fixture');
      await mkdir(fixture);
      await writeFile(
        join(fixture, 'project.json'),
        JSON.stringify({ name: 'fixture' }),
      );
      await run('npm', ['install', '--no-audit', '--no-fund']);
      const local = createRequire(manifest);
      expect(local('nx/package.json').version).toBe(nxVersion);
      const nx = (args: string[]) =>
        run(process.execPath, [local.resolve('nx/bin/nx.js'), ...args]);
      const name = scope + 'asyncapi';
      if (installation === 'registry') {
        const publication = JSON.parse(
          await readFile(
            join(repository, 'packages/asyncapi/package.json'),
            'utf8',
          ),
        );
        await withRegistry(
          await readFile(archive),
          publication,
          async (registry) => {
            await writeFile(
              join(workspace, '.npmrc'),
              `@hao-nx-toolkit:registry=${registry}/\n`,
            );
            await nx([
              'add',
              `${name}@${publication.version}`,
              '--updatePackageScripts=false',
            ]);
          },
        );
      } else {
        const missing = await nx([
          'generate',
          name + ':doctor',
          '--no-interactive',
        ]);
        expect(missing.stdout + missing.stderr).toMatch(
          /Missing @asyncapi\/parser@3\.6\.6/,
        );
        await nx(['generate', name + ':init', '--no-interactive']);
      }

      for (const [tool, version] of Object.entries({
        '@asyncapi/parser': '3.6.6',
        '@asyncapi/bundler': '1.1.1',
        '@stoplight/spectral-cli': '6.17.1',
      })) {
        const installed = JSON.parse(
          await readFile(
            join(workspace, 'node_modules', tool, 'package.json'),
            'utf8',
          ),
        );
        expect(installed.version).toBe(version);
      }

      const before = await snapshot(workspace);
      const governance = [
        'generate',
        name + ':init',
        '--governance',
        '--skipFormat',
        '--no-interactive',
      ];
      for (let i = 0; i < 2; i++) {
        await nx([...governance, '--dry-run']);
        expect(await snapshot(workspace)).toBe(before);
      }
      await nx(governance);
      const configured = await snapshot(workspace);
      await nx(governance);
      expect(await snapshot(workspace)).toBe(configured);
      const { stdout: doctor } = await nx([
        'generate',
        name + ':doctor',
        '--no-interactive',
      ]);
      expect(doctor).toContain('@asyncapi/parser: 3.6.6');
      expect(doctor).not.toMatch(/^(?:go|javac):/m);
      expect(await snapshot(workspace)).toBe(configured);

      const lock = JSON.parse(
        await readFile(join(workspace, 'package-lock.json'), 'utf8'),
      );
      const installedToolkitPackages = Object.keys(lock.packages).filter(
        (key) => key.startsWith('node_modules/' + scope),
      );
      expect(installedToolkitPackages.sort()).toEqual(
        plugins.map((name) => 'node_modules/' + scope + name).sort(),
      );

      for (const plugin of plugins) {
        const name = scope + plugin;
        expect(local.resolve(name)).toContain(sep + 'node_modules' + sep);
        expect(local(name).createNodesV2).toEqual([
          expect.any(String),
          expect.any(Function),
        ]);
        const symbol = plugin + 'Plugin';
        expect(local(name + '/devkit')[symbol]).toBe(name);
        expect(local(name + '/package.json').peerDependencies.nx).toBe(
          '^23.2.0 || ^24.0.0',
        );
        const packageRoot = dirname(local.resolve(name + '/package.json'));
        for (const asset of [
          'README.md',
          'LICENSE',
          'generators.json',
          'executors.json',
          'dist/index.d.ts',
          'dist/devkit/index.d.ts',
          'dist/config/plugin.schema.json',
        ]) {
          await access(join(packageRoot, asset));
        }
        await nx([
          'generate',
          name + ':init',
          '--skipFormat',
          '--no-interactive',
        ]);
      }
      expect(JSON.parse(await readFile(nxJson, 'utf8')).plugins).toEqual(
        plugins.map((name) => ({ plugin: scope + name })),
      );
      const { stdout } = await nx(['show', 'projects', '--json']);
      expect(JSON.parse(stdout)).toEqual(
        expect.arrayContaining(['fixture', 'asyncapi-governance']),
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  },
  240_000,
);

async function snapshot(workspace: string): Promise<string> {
  const digest = createHash('sha256');
  async function directory(relative: string): Promise<void> {
    const entries = await readdir(join(workspace, relative), {
      withFileTypes: true,
    });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!relative && entry.name === '.nx') continue;
      const path = join(relative, entry.name);
      const absolute = join(workspace, path);
      digest.update(JSON.stringify(path));
      if (entry.isDirectory()) await directory(path);
      else if (entry.isSymbolicLink()) digest.update(await readlink(absolute));
      else digest.update(await readFile(absolute));
    }
  }
  await directory('');
  return digest.digest('hex');
}

async function withRegistry(
  archive: Buffer,
  manifest: { name: string; version: string },
  run: (origin: string) => Promise<void>,
) {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url?.split('?')[0] ?? '');
    if (path === `/${manifest.name}`) {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          name: manifest.name,
          'dist-tags': { latest: manifest.version },
          versions: {
            [manifest.version]: {
              ...manifest,
              dist: { tarball: `${origin}/asyncapi.tgz` },
            },
          },
        }),
      );
    } else if (path === '/asyncapi.tgz') {
      response.setHeader('content-type', 'application/octet-stream');
      response.end(archive);
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Registry requires an IPv4 port.');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    await run(origin);
  } finally {
    const closed = new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    server.closeAllConnections();
    await closed;
  }
}
