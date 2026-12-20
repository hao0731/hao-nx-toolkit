import { execa } from 'execa';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';

const plugins = ['asyncapi', 'protobuf'];
const nxVersion = process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0';
const repository = join(import.meta.dirname, '../../..');

it('installs and loads the selected plugin tarballs in a separate workspace', async () => {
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
    const lock = JSON.parse(
      await readFile(join(workspace, 'package-lock.json'), 'utf8'),
    );
    const installedToolkitPackages = Object.keys(lock.packages).filter((key) =>
      key.startsWith('node_modules/' + scope),
    );
    expect(installedToolkitPackages.sort()).toEqual(
      plugins.map((name) => 'node_modules/' + scope + name).sort(),
    );

    const nx = (args: string[]) =>
      run(process.execPath, [local.resolve('nx/bin/nx.js'), ...args]);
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
    expect(JSON.parse(stdout)).toContain('fixture');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}, 240_000);
