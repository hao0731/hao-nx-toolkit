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
import { dirname, join, relative } from 'node:path';

const repository = join(import.meta.dirname, '../../..');
const plugin = '@hao-nx-toolkit/protobuf';
const nxVersion = process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0';

async function generatedFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => {
      const file = relative(root, join(entry.parentPath, entry.name));
      expect(entry.isFile(), file).toBe(true);
      return file;
    })
    .sort();
}

it.skipIf(process.platform === 'win32')(
  'uses Go and Node tools with native Buf settings from a packed plugin',
  async () => {
    const scratch = await realpath(
      await mkdtemp(join(tmpdir(), 'toolkit-native-buf-')),
    );
    const root = join(scratch, 'workspace');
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
    const run = (command: string, args: string[], cwd = root) =>
      execa(command, args, { cwd, env, extendEnv: false, timeout: 120_000 });
    const json = (file: string, value: unknown) =>
      writeFile(join(root, file), JSON.stringify(value));
    const generate = (name: string, ...args: string[]) =>
      nx(['generate', plugin + ':' + name, '--no-interactive', ...args]);
    const local = createRequire(join(root, 'package.json'));
    const nx = (args: string[]) =>
      run(process.execPath, [local.resolve('nx/bin/nx.js'), ...args]);
    const task = (target: string) =>
      nx(['run', target, '--output-style=static']);
    try {
      // Exercise installation under a parent pnpm workspace, like a nested TMPDIR.
      await writeFile(join(scratch, 'package.json'), '{"private":true}');
      await writeFile(
        join(scratch, 'pnpm-workspace.yaml'),
        "packages:\n  - 'packages/*'\n",
      );
      await mkdir(root);
      await run(
        'pnpm',
        ['pack', '--out', join(root, 'protobuf.tgz')],
        join(repository, 'packages/protobuf'),
      );
      await json('package.json', {
        name: 'toolkit-native-buf',
        private: true,
        devDependencies: { nx: nxVersion, [plugin]: 'file:./protobuf.tgz' },
      });
      await json('nx.json', { analytics: false, neverConnectToCloud: true });
      await run('npm', ['install', '--no-audit', '--no-fund', '--include=dev']);
      await generate('init', '--skipFormat');
      const bufManifest = local.resolve('@bufbuild/buf/package.json');
      const buf = (args: string[], cwd: string) =>
        run(
          process.execPath,
          [join(dirname(bufManifest), local(bufManifest).bin.buf), ...args],
          cwd,
        );
      await generate('contract', '--name=inventory-api');
      // Keep the fixture path consistent with the package declared by the source.
      const protoDir = join(
        root,
        'contracts/protobuf/inventory-api/proto/shop/inventory/v1',
      );
      await mkdir(protoDir, { recursive: true });
      await cp(
        join(repository, 'examples/protobuf-only/inventory.proto'),
        join(protoDir, 'inventory.proto'),
      );
      await rm(join(root, 'contracts/protobuf/inventory-api/proto/api'), {
        recursive: true,
      });

      const tools = 'go tools';
      await mkdir(join(root, tools, 'generated'), { recursive: true });
      await cp(
        join(repository, 'examples/protobuf-only/go.mod'),
        join(root, tools, 'go.mod'),
      );
      await cp(
        join(repository, 'examples/protobuf-only/go.sum'),
        join(root, tools, 'go.sum'),
      );
      await run(
        'go',
        [
          'get',
          '-tool',
          'google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11',
          'google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1',
        ],
        join(root, tools),
      );
      const sentinel = join(root, tools, 'generated', 'handwritten.txt');
      await writeFile(sentinel, 'Keep this file.');
      const goTemplate = [
        'version: v2',
        'clean: true',
        'plugins:',
        '  - local: [go, tool, protoc-gen-go]',
        '    out: generated',
        '  - local: [go, tool, protoc-gen-go-grpc]',
        '    out: generated',
        '',
      ].join('\n');
      const generatedProject = async (
        name: string,
        template: string,
        cwd: string,
        inputs: string[],
      ) => {
        const templatePath = name + '.buf.gen.yaml';
        await writeFile(join(root, templatePath), template);
        await generate(
          'codegen',
          '--contract=inventory-api',
          '--preset=custom',
          '--name=' + name,
          '--template=' + templatePath,
        );
        const project = 'libs/generated/protobuf/' + name;
        const manifest = project + '/protobuf.codegen.json';
        const config = JSON.parse(await readFile(join(root, manifest), 'utf8'));
        await json(manifest, {
          ...config,
          workingDirectory: cwd,
          additionalInputs: inputs.map((file) => '{workspaceRoot}/' + file),
        });
        return project;
      };
      const goProject = await generatedProject(
        'inventory-go',
        goTemplate,
        tools,
        [tools + '/go.mod', tools + '/go.sum'],
      );
      await task('inventory-go:codegen');
      const parity = join(root, 'native-output');
      await mkdir(parity);
      const image = join(
        root,
        'dist/contracts/protobuf/inventory-api/schema.binpb',
      );
      await buf(
        [
          'generate',
          image,
          '--template',
          join(root, goProject, 'buf.gen.yaml'),
          '--output',
          parity,
        ],
        join(root, tools),
      );
      const stubs =
        'generated/example.com/shop/libs/generated/protobuf/inventory-rpc-go/generated/shop/inventory/v1';
      const goOutput = join(root, goProject, stubs);
      const bufOutputRoot = join(parity, 'generated');
      const nxOutputRoot = join(root, goProject, 'generated');
      const expectedFiles = await generatedFiles(bufOutputRoot);
      const actualFiles = await generatedFiles(nxOutputRoot);
      expect(actualFiles).toContain('.protobuf-generated.json');
      expect(
        actualFiles.filter((file) => file !== '.protobuf-generated.json'),
      ).toEqual(expectedFiles);
      for (const file of expectedFiles) {
        expect(await readFile(join(nxOutputRoot, file)), file).toEqual(
          await readFile(join(bufOutputRoot, file)),
        );
      }
      for (const file of ['inventory.pb.go', 'inventory_grpc.pb.go']) {
        await cp(join(goOutput, file), join(root, tools, 'generated', file));
      }
      await run('go', ['test', './generated'], join(root, tools));
      expect(await readFile(sentinel, 'utf8')).toBe('Keep this file.');
      expect(
        await readFile(join(root, goProject, 'buf.gen.yaml'), 'utf8'),
      ).toBe(goTemplate);
      await task('inventory-go:check-generated');
      await json(tools + '/project.json', {
        name: 'inventory-go-tools',
      });
      await mkdir(join(root, 'inventory-client'));
      await json('inventory-client/project.json', {
        name: 'inventory-client',
        targets: {
          build: { command: 'node --version' },
        },
      });
      await generate(
        'connect',
        '--consumer=inventory-client',
        '--generated=inventory-go',
        '--targets=build',
      );
      for (const file of [
        tools + '/go.mod',
        goProject + '/buf.gen.yaml',
        'package-lock.json',
      ]) {
        const { stdout } = await nx([
          'affected',
          '-t',
          'codegen,build',
          '--files=' + file,
          '--graph=stdout',
        ]);
        const { tasks: taskGraph } = JSON.parse(stdout);
        expect(Object.keys(taskGraph.tasks), file).toEqual(
          expect.arrayContaining([
            'inventory-go:codegen',
            'inventory-client:build',
          ]),
        );
        const dependencies = (task: string) =>
          (taskGraph.dependencies[task] as (string | { id: string })[]).map(
            (dependency) =>
              typeof dependency === 'string' ? dependency : dependency.id,
          );
        expect(dependencies('inventory-client:build'), file).toContain(
          'inventory-go:codegen',
        );
        const upstream = new Set<string>();
        const visit = (task: string) => {
          if (upstream.has(task)) return;
          upstream.add(task);
          dependencies(task).forEach(visit);
        };
        visit('inventory-go:codegen');
        expect(upstream.has('inventory-client:build'), file).toBe(false);
      }
      const alternate = 'alternate-go';
      await mkdir(join(root, alternate), { recursive: true });
      for (const file of ['go.mod', 'go.sum']) {
        await cp(join(root, tools, file), join(root, alternate, file));
      }
      await run(
        'go',
        ['get', 'google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.5.1'],
        join(root, alternate),
      );
      const alternateProject = await generatedProject(
        'inventory-alternate',
        goTemplate,
        alternate,
        [alternate + '/go.mod', alternate + '/go.sum'],
      );
      await task('inventory-alternate:codegen');
      expect(
        await readFile(
          join(root, alternateProject, stubs, 'inventory_grpc.pb.go'),
          'utf8',
        ),
      ).toContain('protoc-gen-go-grpc v1.5.1');
      const generatedStub = join(goOutput, 'inventory_grpc.pb.go');
      const previousStub = await readFile(generatedStub, 'utf8');
      expect(previousStub).toContain('protoc-gen-go-grpc v1.6.1');
      await run(
        'go',
        ['mod', 'edit', '-module=example.com/alternate'],
        join(root, alternate),
      );
      await writeFile(
        join(root, 'go.work'),
        'go 1.26.2\nuse (\n "./go tools"\n ./alternate-go\n)\n',
      );
      env.GOWORK = join(root, 'go.work');
      await task('inventory-alternate:codegen');
      expect(
        await readFile(
          join(root, alternateProject, stubs, 'inventory_grpc.pb.go'),
          'utf8',
        ),
      ).toContain('protoc-gen-go-grpc v1.6.1');
      env.GOWORK = 'off';

      const templatePath = join(root, goProject, 'buf.gen.yaml');
      await writeFile(
        templatePath,
        goTemplate.replace(
          'tool, protoc-gen-go-grpc',
          'tool, missing-protobuf-tool',
        ),
      );
      await expect(task('inventory-go:codegen')).rejects.toThrow(
        'missing-protobuf-tool',
      );
      expect(await readFile(generatedStub, 'utf8')).toBe(previousStub);
      expect(await readFile(sentinel, 'utf8')).toBe('Keep this file.');
      await writeFile(templatePath, goTemplate);

      for (const [manager, version] of [
        ['npm', '2.10.1'],
        ['pnpm', '2.17.0'],
      ]) {
        const directory = 'consumer-' + manager;
        const cwd = join(root, directory);
        await mkdir(cwd);
        await json(directory + '/package.json', {
          name: directory,
          private: true,
          devDependencies: {
            '@bufbuild/protoc-gen-es': version,
            '@bufbuild/protobuf': version,
            typescript: '5.9.3',
          },
        });
        if (manager === 'pnpm') {
          // Keep pnpm installs local to the consumer, excluding ancestor workspaces.
          await writeFile(join(cwd, 'pnpm-workspace.yaml'), 'packages: []\n');
        }
        await run(
          manager,
          manager === 'npm'
            ? ['install', '--no-fund', '--no-audit']
            : ['install'],
          cwd,
        );
        const command =
          manager === 'npm'
            ? '[npm, exec, --, protoc-gen-es]'
            : '[pnpm, --silent, exec, protoc-gen-es]';
        const projectName = 'inventory-' + manager;
        const tsProject = await generatedProject(
          projectName,
          [
            'version: v2',
            'plugins:',
            '  - local: ' + command,
            '    out: generated',
            '    opt: [target=ts]',
            '',
          ].join('\n'),
          directory,
          [
            directory + '/package.json',
            ...(manager === 'pnpm' ? [directory + '/pnpm-workspace.yaml'] : []),
            directory +
              (manager === 'npm' ? '/package-lock.json' : '/pnpm-lock.yaml'),
          ],
        );
        const config = JSON.parse(
          (await nx(['show', 'project', projectName, '--json'])).stdout,
        );
        expect(config.targets.codegen.cache).toBe(false);
        const relativeSource =
          tsProject + '/generated/shop/inventory/v1/inventory_pb.ts';
        await writeFile(
          join(cwd, 'build.cjs'),
          [
            'const { appendFileSync, copyFileSync } = require("node:fs");',
            'const { execFileSync } = require("node:child_process");',
            'const { join } = require("node:path");',
            `const source = ${JSON.stringify(relativeSource)};`,
            'const scratch = join(__dirname, "node_modules");',
            'copyFileSync(source, join(scratch, "inventory_pb.ts"));',
            'appendFileSync(join(scratch, "build-runs"), "built\\n");',
            'execFileSync(process.execPath, [require.resolve("typescript/bin/tsc"), "--noEmit", "--strict", "--module", "nodenext", "inventory_pb.ts"], { cwd: scratch, stdio: "inherit" });',
          ].join('\n'),
        );
        await json(directory + '/project.json', {
          name: directory,
          targets: {
            build: {
              command: 'node ' + directory + '/build.cjs',
              cache: true,
              inputs: ['{projectRoot}/build.cjs'],
            },
          },
        });
        await generate(
          'connect',
          '--consumer=' + directory,
          '--generated=' + projectName,
          '--targets=build',
        );
        await task(directory + ':build');
        const builtSource = join(cwd, 'node_modules/inventory_pb.ts');
        expect(await readFile(builtSource, 'utf8')).toContain(
          'protoc-gen-es v' + version,
        );
        expect(await readFile(builtSource)).toEqual(
          await readFile(join(root, relativeSource)),
        );
        if (manager === 'pnpm') {
          const invocations = join(cwd, 'node_modules/build-runs');
          await task(directory + ':build');
          expect(await readFile(invocations, 'utf8')).toBe('built\n');

          const manifestPath = tsProject + '/protobuf.codegen.json';
          const generation = JSON.parse(
            await readFile(join(root, manifestPath), 'utf8'),
          );
          const templatePath = join(root, tsProject, 'buf.gen.yaml');
          const template = await readFile(templatePath, 'utf8');
          await json(manifestPath, {
            ...generation,
            workingDirectory: 'consumer-npm',
          });
          await writeFile(
            templatePath,
            template.replace(command, '[npm, exec, --, protoc-gen-es]'),
          );

          await task(directory + ':build');
          expect(await readFile(invocations, 'utf8')).toBe('built\nbuilt\n');
          expect(await readFile(builtSource, 'utf8')).toContain(
            'protoc-gen-es v2.10.1',
          );
          expect(await readFile(builtSource)).toEqual(
            await readFile(join(root, relativeSource)),
          );
        }
        await task(projectName + ':check-generated');
      }
    } finally {
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  360_000,
);
