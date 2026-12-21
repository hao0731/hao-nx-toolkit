import { execa } from 'execa';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const repository = join(import.meta.dirname, '../../..');
const example = join(repository, 'examples/protobuf-only');
const plugin = '@hao-nx-toolkit/protobuf';
const image =
  process.env.TOOLKIT_E2E_BUF_IMAGE ?? 'toolkit-buf-java-fixture:local';

it.skipIf(process.env.TOOLKIT_E2E_BUF_RUNTIME !== '1')(
  'compiles and runs a Java client from both Docker generation modes',
  async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'toolkit-docker-buf-')),
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.startsWith('NX_') && key !== 'NODE_PATH',
      ),
    );
    Object.assign(env, {
      NX_DAEMON: 'false',
      NX_ISOLATE_PLUGINS: 'false',
      NX_NO_CLOUD: 'true',
      NX_SKIP_LOG_GROUPING: 'true',
      FORCE_COLOR: '0',
      GOWORK: 'off',
    });
    const run = (command: string, args: string[], extraEnv = {}) =>
      execa(command, args, {
        cwd: root,
        env: { ...env, ...extraEnv },
        extendEnv: false,
        timeout: 120_000,
      });
    const json = (file: string, value: unknown) =>
      writeFile(join(root, file), JSON.stringify(value));
    const local = createRequire(join(root, 'package.json'));
    const nx = (args: string[], extraEnv = {}) =>
      run(process.execPath, [local.resolve('nx/bin/nx.js'), ...args], extraEnv);
    const generate = (name: string, ...args: string[]) =>
      nx(['generate', plugin + ':' + name, '--no-interactive', ...args]);
    const task = (target: string, extraEnv = {}) =>
      nx(['run', target, '--output-style=static'], extraEnv);
    try {
      await execa('pnpm', ['pack', '--out', join(root, 'protobuf.tgz')], {
        cwd: join(repository, 'packages/protobuf'),
        timeout: 120_000,
      });
      await json('package.json', {
        name: 'toolkit-docker-buf',
        private: true,
        devDependencies: {
          nx: process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0',
          [plugin]: 'file:./protobuf.tgz',
        },
      });
      await json('nx.json', { analytics: false, neverConnectToCloud: true });
      await run('npm', ['install', '--no-audit', '--no-fund', '--include=dev']);
      await generate('init', '--skipFormat');
      await generate('contract', '--name=inventory-rpc');
      const proto = join(root, 'contracts/protobuf/inventory-rpc/proto');
      const inventoryProto = join(proto, 'shop/inventory/v1');
      await mkdir(inventoryProto, { recursive: true });
      await cp(
        join(example, 'inventory.proto'),
        join(inventoryProto, 'inventory.proto'),
      );
      await rm(join(proto, 'api'), { recursive: true });

      await generate(
        'codegen',
        '--contract=inventory-rpc',
        '--name=inventory-rpc-go',
        '--preset=go-grpc',
      );
      await task('inventory-rpc-go:codegen');
      for (const file of ['go.mod', 'go.sum', 'inventory_test.go']) {
        await cp(join(example, file), join(root, file));
      }

      const hostProtoc = (await run('which', ['protoc'])).stdout.trim();
      const hostTemplate = JSON.stringify({
        version: 'v2',
        plugins: [
          {
            protoc_builtin: 'java',
            protoc_path: hostProtoc,
            out: 'generated/messages',
          },
          {
            local: [
              'docker',
              'run',
              '--rm',
              '-i',
              '--pull=never',
              '--network=none',
              image,
            ],
            out: 'generated/grpc',
          },
        ],
      });
      const containerTemplate = JSON.stringify({
        version: 'v2',
        plugins: [
          {
            protoc_builtin: 'java',
            protoc_path: '/usr/local/bin/protoc',
            out: 'generated/messages',
          },
          {
            local: '/usr/local/bin/protoc-gen-grpc-java',
            out: 'generated/grpc',
          },
        ],
      });
      for (const [name, template] of [
        ['inventory-java-plugin', hostTemplate],
        ['inventory-java-runtime', containerTemplate],
      ]) {
        const templateFile = name + '.yaml';
        await writeFile(join(root, templateFile), template);
        await generate(
          'codegen',
          '--contract=inventory-rpc',
          '--name=' + name,
          '--preset=custom',
          '--template=' + templateFile,
        );
      }

      const nxConfig = JSON.parse(
        await readFile(join(root, 'nx.json'), 'utf8'),
      );
      const registration = nxConfig.plugins.find(
        (entry: { plugin: string }) => entry.plugin === plugin,
      );
      const runtime = { type: 'docker', image };
      registration.options = { ...registration.options, runtime };
      await json('nx.json', nxConfig);
      const javaRoot = (name: string) => 'libs/generated/protobuf/' + name;
      const manifestPath = (name: string) =>
        javaRoot(name) + '/protobuf.codegen.json';
      for (const name of ['inventory-rpc-go', 'inventory-java-plugin']) {
        const file = manifestPath(name);
        const current = JSON.parse(await readFile(join(root, file), 'utf8'));
        await json(file, { ...current, runtime: { type: 'local' } });
      }

      // A host lookup for Java tools would select these commands and fail.
      const trapBin = join(root, 'host-bin');
      await mkdir(trapBin);
      for (const tool of ['protoc', 'protoc-gen-grpc-java']) {
        await writeFile(join(trapBin, tool), '#!/bin/sh\nexit 127\n', {
          mode: 0o755,
        });
      }
      const isolatedPath = { PATH: trapBin + delimiter + env.PATH };
      const classpathFile = join(root, 'classpath.txt');
      await run('mvn', [
        '-q',
        '-f',
        join(repository, 'tools/contracts-smoke/runtime/pom.xml'),
        'dependency:build-classpath',
        '-Dmdep.outputFile=' + classpathFile,
      ]);
      const classpath = (await readFile(classpathFile, 'utf8')).trim();

      const sourcesByMode: Buffer[][] = [];
      for (const [name, template] of [
        ['inventory-java-plugin', hostTemplate],
        ['inventory-java-runtime', containerTemplate],
      ]) {
        const configured = JSON.parse(
          (await nx(['show', 'project', name, '--json'])).stdout,
        );
        expect(configured.targets.codegen.cache).toBe(false);
        expect(configured.targets['check-generated'].cache).toBe(false);
        await task(name + ':codegen', isolatedPath);
        await task(name + ':check-generated', isolatedPath);
        expect(
          await readFile(join(root, javaRoot(name), 'buf.gen.yaml'), 'utf8'),
        ).toBe(template);
        const dirs = ['messages', 'grpc'].map((part) =>
          join(
            root,
            javaRoot(name),
            'generated',
            part,
            'com/example/shop/inventory/v1',
          ),
        );
        const sources = (
          await Promise.all(
            dirs.map(async (dir) =>
              (await readdir(dir))
                .filter((file) => file.endsWith('.java'))
                .sort()
                .map((file) => join(dir, file)),
            ),
          )
        ).flat();
        expect(
          sources.some((source) =>
            source.endsWith('/ReserveStockRequest.java'),
          ),
        ).toBe(true);
        expect(
          sources.some((source) =>
            source.endsWith('/InventoryServiceGrpc.java'),
          ),
        ).toBe(true);
        sourcesByMode.push(
          await Promise.all(sources.map((source) => readFile(source))),
        );
        const classes = join(root, name + '-classes');
        await mkdir(classes);
        await run('javac', [
          '-cp',
          classpath,
          '-d',
          classes,
          ...sources,
          join(example, 'InventoryClient.java'),
        ]);
        const rpc = await run(
          'go',
          ['test', '-mod=readonly', '-count=1', '-v', '.'],
          {
            INVENTORY_JAVA_CLASSPATH: classes + delimiter + classpath,
          },
        );
        for (const scenario of [
          'EC01',
          'EC01-other-id',
          'EC02',
          'EC03',
          'EC03-negative',
        ]) {
          expect(rpc.stdout).toContain(
            `--- PASS: TestGeneratedInventoryRPC/Java/${scenario} (`,
          );
        }
      }
      expect(sourcesByMode[1]).toEqual(sourcesByMode[0]);
      const name = 'inventory-java-runtime';
      const file = manifestPath(name);
      const settings = JSON.parse(await readFile(join(root, file), 'utf8'));
      const stub = join(
        root,
        javaRoot(name),
        'generated/grpc/com/example/shop/inventory/v1/InventoryServiceGrpc.java',
      );
      const prior = await readFile(stub);
      await json(file, {
        ...settings,
        runtime: { type: 'docker', image: 'invalid.example/missing-fixture:1' },
      });
      await expect(task(name + ':codegen')).rejects.toThrow(
        /Docker image inspection failed.*missing-fixture/s,
      );
      expect(await readFile(stub)).toEqual(prior);
      await json(file, settings);
      await writeFile(
        stub,
        Buffer.concat([prior, Buffer.from('\n// local change\n')]),
      );
      await expect(
        task(name + ':check-generated', isolatedPath),
      ).rejects.toThrow(/modified/i);
      expect(await readFile(stub, 'utf8')).toContain('// local change');
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  360_000,
);
