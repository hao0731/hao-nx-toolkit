import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { execa } from 'execa';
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

const plugins = ['protobuf'];
const packageName = '@hao-nx-toolkit/protobuf';
const nxVersion = process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0';
const repository = join(import.meta.dirname, '../../..');

async function withRegistry(
  archive: Buffer,
  manifest: { name: string; version: string },
  run: (origin: string) => Promise<void>,
): Promise<void> {
  const server = createServer((request, response) => {
    const route = decodeURIComponent(request.url?.split('?')[0] ?? '');
    if (route === '/' + packageName) {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          name: packageName,
          'dist-tags': { latest: manifest.version },
          versions: {
            [manifest.version]: {
              ...manifest,
              dist: { tarball: origin + '/protobuf.tgz' },
            },
          },
        }),
      );
    } else if (route === '/protobuf.tgz') {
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
    throw new Error('Registry failed to bind.');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    await run(origin);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  }
}

async function workspaceDigest(root: string): Promise<string> {
  const hash = createHash('sha256');
  async function visit(directory: string, top = false): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      // Nx may record graph state while planning a dry run.
      if (top && entry.name === '.nx') continue;
      const path = join(directory, entry.name);
      hash.update(entry.name + '\0');
      if (entry.isDirectory()) await visit(path);
      else if (entry.isSymbolicLink()) hash.update(await readlink(path));
      else if (entry.isFile()) hash.update(await readFile(path));
      hash.update('\0');
    }
  }
  await visit(root, true);
  return hash.digest('hex');
}

it.each(['tarball', 'nx add'])(
  'installs and initializes Protobuf using %s',
  async (mode) => {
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
      for (const plugin of plugins) {
        const archive = join(workspace, plugin + '.tgz');
        await run(
          'pnpm',
          ['pack', '--out', archive],
          join(repository, 'packages', plugin),
        );
        if (mode === 'tarball')
          dependencies[scope + plugin] = 'file:./' + plugin + '.tgz';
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
      if (mode === 'nx add') {
        const published = JSON.parse(
          await readFile(
            join(repository, 'packages/protobuf/package.json'),
            'utf8',
          ),
        );
        await withRegistry(
          await readFile(join(workspace, 'protobuf.tgz')),
          published,
          async (origin) => {
            await writeFile(
              join(workspace, '.npmrc'),
              `${scope.slice(0, -1)}:registry=${origin}/\n`,
            );
            await nx([
              'add',
              packageName + '@' + published.version,
              '--updatePackageScripts=false',
            ]);
          },
        );
        expect(JSON.parse(await readFile(nxJson, 'utf8')).plugins).toEqual([
          { plugin: packageName },
        ]);
      }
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
      expect(local('@bufbuild/buf/package.json').version).toBe('1.76.0');
      const doctor = await nx([
        'generate',
        packageName + ':doctor',
        '--no-interactive',
      ]);
      expect(doctor.stdout).toContain('Buf: 1.76.0');
      expect(doctor.stdout).not.toMatch(/javac|protoc-gen-go/);

      const init = [
        'generate',
        packageName + ':init',
        '--governance',
        '--skipFormat',
        '--no-interactive',
      ];
      const before = await workspaceDigest(workspace);
      const dry = await nx([...init, '--dry-run']);
      expect(dry.stdout).toContain('protobuf-governance/project.json');
      expect(await workspaceDigest(workspace)).toBe(before);
      await nx(init);
      const configured = await workspaceDigest(workspace);
      await nx(init);
      expect(await workspaceDigest(workspace)).toBe(configured);
      const governance = JSON.parse(
        await readFile(
          join(workspace, 'protobuf-governance/project.json'),
          'utf8',
        ),
      );
      expect(governance.targets['check-deletions']).toMatchObject({
        cache: false,
        executor: packageName + ':check-deletions',
      });
      const { stdout } = await nx(['show', 'projects', '--json']);
      expect(JSON.parse(stdout)).toContain('fixture');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  },
  240_000,
);
