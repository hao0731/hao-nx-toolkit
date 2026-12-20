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
import { delimiter, dirname, join, sep } from 'node:path';

const plugins = ['protobuf'];
const packageName = '@hao-nx-toolkit/protobuf';
const nxVersion = process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0';
const repository = join(import.meta.dirname, '../../..');
const goImport =
  'example.com/status/libs/generated/protobuf/status-go/generated/corp/status/v1;statusv1';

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
      if (mode === 'tarball') {
        const generate = (generator: string, ...options: string[]) =>
          nx([
            'generate',
            packageName + ':' + generator,
            '--no-interactive',
            ...options,
          ]);
        const contract = [
          '--name=status-api',
          '--directory=contracts/status api',
          '--package=corp.status.v1',
          '--goPackage=' + goImport,
          '--javaPackage=com.example.status.v1',
        ];
        await generate('contract', ...contract, '--dry-run');
        expect(await workspaceDigest(workspace)).toBe(configured);
        await generate('contract', ...contract);
        const generatedProject = [
          '--contract=status-api',
          '--name=status-go',
          '--preset=go-grpc',
        ];
        const beforeCodegen = await workspaceDigest(workspace);
        await generate('codegen', ...generatedProject, '--dry-run');
        expect(await workspaceDigest(workspace)).toBe(beforeCodegen);
        await generate('codegen', ...generatedProject);
        const generatedRoot = join(
          workspace,
          'libs/generated/protobuf/status-go',
        );
        expect(
          JSON.parse(
            await readFile(
              join(generatedRoot, 'protobuf.codegen.json'),
              'utf8',
            ),
          ),
        ).toMatchObject({
          contract: 'status-api',
          config: 'buf.gen.yaml',
          outputDirectory: 'generated',
          generatedMode: 'committed',
        });
        const scaffold = await workspaceDigest(workspace);
        await generate('contract', ...contract);
        expect(await workspaceDigest(workspace)).toBe(scaffold);
        await expect(
          generate('contract', '--name=status-api', '--directory=elsewhere'),
        ).rejects.toThrow(/already exists/);
        await expect(
          generate(
            'contract',
            '--name=another',
            '--directory=contracts/status api',
          ),
        ).rejects.toThrow(/already contains project/);
        expect(await workspaceDigest(workspace)).toBe(scaffold);
        const status = join(workspace, 'contracts', 'status api');
        const buf = (...args: string[]) =>
          run(
            process.execPath,
            [join(workspace, 'node_modules/@bufbuild/buf/bin/buf'), ...args],
            status,
          );
        const nxConfig = JSON.parse(await readFile(nxJson, 'utf8'));
        await writeFile(
          nxJson,
          JSON.stringify({
            ...nxConfig,
            plugins: [
              {
                plugin: packageName,
                options: {
                  lintTargetName: 'proto-lint',
                  bundleTargetName: 'proto-image',
                  bundleDirectory: 'dist/proto images',
                },
              },
            ],
          }),
        );
        const target = (name: string) =>
          nx([
            'run',
            'status-api:' +
              ({ lint: 'proto-lint', bundle: 'proto-image' }[name] ?? name),
            '--output-style=static',
          ]);
        const { stdout: descriptions } = await nx([
          'show',
          'project',
          'status-api',
          '--json',
        ]);
        const {
          resolveProtobufContract,
          createBundleDependency,
          createBundleInput,
        } = local(packageName + '/devkit');
        const descriptor = resolveProtobufContract(
          {
            nodes: { 'status-api': { data: JSON.parse(descriptions) } },
            dependencies: {},
          },
          'status-api',
        );
        expect(descriptor).toEqual({
          name: 'status-api',
          protocol: 'protobuf',
          root: 'contracts/status api',
          module: 'contracts/status api/proto',
          bundle: {
            target: 'proto-image',
            output: 'dist/proto images/status-api/schema.binpb',
          },
        });
        expect(createBundleDependency(descriptor)).toEqual({
          projects: ['status-api'],
          target: 'proto-image',
          params: 'ignore',
        });
        expect(createBundleInput(descriptor)).toEqual({
          dependentTasksOutputFiles: '**/schema.binpb',
        });
        await writeFile(
          join(workspace, 'consumer.cts'),
          `
          import { resolveProtobufContract, createBundleDependency, createBundleInput, type ProtobufContractDescriptor } from '@hao-nx-toolkit/protobuf/devkit';
          declare const graph: Parameters<typeof resolveProtobufContract>[0];
          const contract: ProtobufContractDescriptor = resolveProtobufContract(graph, 'status-api');
          const protocol: 'protobuf' = contract.protocol;
          createBundleDependency(contract);
          createBundleInput(contract);
        `,
        );
        await run(process.execPath, [
          join(repository, 'node_modules/typescript/bin/tsc'),
          '--noEmit',
          '--skipLibCheck',
          '--strict',
          '--module',
          'NodeNext',
          'consumer.cts',
        ]);
        await target('lint');
        const invalid = join(status, 'proto/corp/status/v1/diagnostic.proto');
        await writeFile(
          invalid,
          'syntax = "proto3"; package corp.status.v1; message BAD_name {}',
        );
        await expect(target('lint')).rejects.toThrow(
          /diagnostic[.]proto.*Message name "BAD_name"/s,
        );
        await rm(invalid);
        const source = join(status, 'proto/corp/status/v1/api.proto');
        const canonical = await readFile(source, 'utf8');
        const unformatted = canonical.replace('syntax = ', 'syntax=');
        await writeFile(source, unformatted);
        await expect(target('format-check')).rejects.toThrow(/api[.]proto/);
        expect(await readFile(source, 'utf8')).toBe(unformatted);
        await target('format');
        expect(await readFile(source, 'utf8')).toBe(canonical);
        await target('format-check');
        const importFile = join(status, 'proto/corp/status/v1/detail.proto');
        const detail = `syntax = "proto3";
package corp.status.v1;
import "google/protobuf/descriptor.proto";
option go_package = "${goImport}";
option java_multiple_files = true;
option java_package = "com.example.status.v1";
extend google.protobuf.MessageOptions {
  string category = 51000;
}
message Detail { string value = 1; }
`;
        await writeFile(importFile, detail);
        const importing =
          canonical.replace(
            'package corp.status.v1;',
            'package corp.status.v1; import "corp/status/v1/detail.proto";',
          ) +
          '\nmessage Record { option (category) = "inventory"; Detail detail = 1; }\n';
        await writeFile(source, importing);
        await target('bundle');
        const image = join(
          workspace,
          'dist/proto images/status-api/schema.binpb',
        );
        const originalImage = await readFile(image);
        const toolDir = join(workspace, 'go-tools');
        await mkdir(toolDir);
        env.GOBIN = toolDir;
        env.PATH = toolDir + delimiter + env.PATH;
        await run('go', [
          'install',
          'google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11',
        ]);
        await run('go', [
          'install',
          'google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1',
        ]);
        const codegen = () =>
          nx(['run', 'status-go:codegen', '--output-style=static']);
        if (process.env.TOOLKIT_E2E_JAVA_GRPC === '1') {
          await generate(
            'codegen',
            '--contract=status-api',
            '--name=status-java',
            '--preset=java-grpc',
          );
          const both = await nx([
            'run-many',
            '-t',
            'codegen',
            '-p',
            'status-go,status-java',
            '--output-style=static',
          ]);
          expect(
            both.stdout.match(/> nx run status-api:proto-image\b/g),
          ).toHaveLength(1);
          const java = join(
            workspace,
            'libs/generated/protobuf/status-java/generated',
          );
          const messages = join(java, 'messages/com/example/status/v1');
          const grpc = join(java, 'grpc/com/example/status/v1');
          expect(
            await readFile(join(messages, 'GetStatusResponse.java'), 'utf8'),
          ).toContain('class GetStatusResponse');
          expect(
            await readFile(join(grpc, 'StatusServiceGrpc.java'), 'utf8'),
          ).toContain('class StatusServiceGrpc');
          const pom = join(repository, 'tools/contracts-smoke/runtime/pom.xml');
          const classpath = join(workspace, 'java-classpath.txt');
          await run('mvn', [
            '-B',
            '-f',
            pom,
            'org.apache.maven.plugins:maven-dependency-plugin:3.11.0:build-classpath',
            '-Dmdep.outputFile=' + classpath,
          ]);
          const classes = join(workspace, 'java-classes');
          await mkdir(classes);
          const sources = await Promise.all(
            [messages, grpc].map(async (dir) =>
              (await readdir(dir))
                .filter((file) => file.endsWith('.java'))
                .map((file) => join(dir, file)),
            ),
          );
          await run('javac', [
            '-cp',
            (await readFile(classpath, 'utf8')).trim(),
            '-d',
            classes,
            ...sources.flat(),
          ]);
          expect(await readFile(image)).toEqual(originalImage);
        } else {
          await codegen();
        }
        // CodeGeneratorResponse with one hello.txt file whose content is ok.
        const customTool = join(workspace, 'emit-text.cjs');
        await writeFile(
          customTool,
          "process.stdin.resume(); process.stdin.on('end', () => " +
            "process.stdout.write(Buffer.from('7a0f0a0968656c6c6f2e7478747a026f6b', 'hex')));",
        );
        const customConfig = join(workspace, 'custom.buf.gen.yaml');
        await writeFile(
          customConfig,
          JSON.stringify({
            version: 'v2',
            clean: true,
            plugins: [{ local: ['node', customTool], out: 'generated' }],
          }),
        );
        await generate(
          'codegen',
          '--contract=status-api',
          '--name=status-custom',
          '--preset=custom',
          '--template=custom.buf.gen.yaml',
        );
        const customProject = join(
          workspace,
          'libs/generated/protobuf/status-custom',
        );
        const runCustom = () =>
          nx(['run', 'status-custom:codegen', '--output-style=static']);
        await runCustom();
        const customOutput = join(customProject, 'generated/hello.txt');
        expect(await readFile(customOutput, 'utf8')).toBe('ok');
        await runCustom();
        const targetInfo = await nx([
          'show',
          'project',
          'status-custom',
          '--json',
        ]);
        expect(JSON.parse(targetInfo.stdout).targets.codegen.cache).toBe(false);
        await writeFile(customOutput, 'hand-edited');
        await expect(runCustom()).rejects.toThrow(/unmanaged file/);
        expect(await readFile(customOutput, 'utf8')).toBe('hand-edited');
        await writeFile(customOutput, 'ok');
        expect(await readFile(source, 'utf8')).toBe(importing);
        expect(await readFile(image)).toEqual(originalImage);
        const stubs = join(generatedRoot, 'generated/corp/status/v1');
        expect(await readFile(join(stubs, 'api.pb.go'), 'utf8')).toContain(
          'type GetStatusResponse struct',
        );
        expect(await readFile(join(stubs, 'api_grpc.pb.go'), 'utf8')).toContain(
          'RegisterStatusServiceServer',
        );
        const generatedOutput = join(generatedRoot, 'generated');
        const expectedOutput = await workspaceDigest(generatedOutput);
        const repeat = await codegen();
        expect(repeat.stdout).toMatch(
          /status-go:codegen[^\n]*\[(?:local|remote) cache\]/,
        );
        await rm(generatedOutput, { recursive: true });
        const restoredCode = await codegen();
        expect(restoredCode.stdout).toMatch(
          /status-go:codegen[^\n]*\[(?:local|remote) cache\]/,
        );
        expect(await workspaceDigest(generatedOutput)).toBe(expectedOutput);

        const handWritten = join(stubs, 'notes.txt');
        await writeFile(handWritten, 'keep me');
        await expect(codegen()).rejects.toThrow(/unmanaged file/);
        expect(await readFile(handWritten, 'utf8')).toBe('keep me');
        await rm(handWritten);

        const generator = join(
          toolDir,
          'protoc-gen-go' + (process.platform === 'win32' ? '.exe' : ''),
        );
        const generatorBytes = await readFile(generator);
        try {
          await writeFile(generator, 'unusable executable');
          await expect(codegen()).rejects.toThrow(/protoc-gen-go/);
          expect(await workspaceDigest(generatedOutput)).toBe(expectedOutput);
        } finally {
          await writeFile(generator, generatorBytes);
        }

        const nativeTemplate = join(generatedRoot, 'buf.gen.yaml');
        const templateSource = await readFile(nativeTemplate, 'utf8');
        try {
          await writeFile(
            nativeTemplate,
            templateSource.replaceAll(
              'paths=source_relative',
              'paths=unsupported',
            ),
          );
          await expect(codegen()).rejects.toThrow(/unsupported/);
          expect(await workspaceDigest(generatedOutput)).toBe(expectedOutput);
          expect(await readdir(generatedRoot)).not.toContain(
            'generated.protobuf-staging',
          );
          await writeFile(
            nativeTemplate,
            templateSource.replaceAll('out: generated', 'out: ../unsafe'),
          );
          await expect(codegen()).rejects.toThrow(
            /relative path inside the workspace/,
          );
          expect(await workspaceDigest(generatedOutput)).toBe(expectedOutput);
        } finally {
          await writeFile(nativeTemplate, templateSource);
        }
        for (const name of ['go.mod', 'go.sum', 'status_test.go']) {
          const fixtureFile = join(
            import.meta.dirname,
            '../fixtures',
            name + '.txt',
          );
          await writeFile(join(workspace, name), await readFile(fixtureFile));
        }
        const rpc = await run('go', [
          'test',
          '-mod=readonly',
          '-count=1',
          '-v',
          '.',
        ]);
        expect(rpc.stdout).toContain('--- PASS: TestGeneratedStatusRPC');

        const nestedProject = join(generatedRoot, 'generated/nested');
        await mkdir(nestedProject);
        await writeFile(
          join(nestedProject, 'project.json'),
          JSON.stringify({ name: 'nested' }),
        );
        try {
          await expect(nx(['show', 'projects', '--json'])).rejects.toThrow(
            /overlaps project root/,
          );
        } finally {
          await rm(nestedProject, { recursive: true });
        }
        await rm(image);
        const restored = await target('bundle');
        expect(restored.stdout).toMatch(
          /proto-image[^\n]*\[(?:local|remote) cache\]/,
        );
        expect(await readFile(image)).toEqual(originalImage);
        const inspected = join(workspace, 'inspect.json');
        await buf('build', image, '--output', inspected);
        const { file } = JSON.parse(await readFile(inspected, 'utf8'));
        expect(file).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: 'corp/status/v1/detail.proto' }),
            expect.objectContaining({
              name: 'corp/status/v1/api.proto',
              dependency: ['corp/status/v1/detail.proto'],
              messageType: expect.arrayContaining([
                expect.objectContaining({
                  name: 'Record',
                  options: { '[corp.status.v1.category]': 'inventory' },
                }),
              ]),
              sourceCodeInfo: {
                location: expect.arrayContaining([expect.any(Object)]),
              },
            }),
          ]),
        );
        await rm(importFile);
        await expect(target('bundle')).rejects.toThrow(
          /imported file does not exist/,
        );
        expect(await readFile(image)).toEqual(originalImage);
        await writeFile(
          importFile,
          detail.replace('string value', 'int32 value'),
        );
        await target('bundle');
        expect(await readFile(image)).not.toEqual(originalImage);
        const contractConfig = join(status, 'buf.yaml');
        const originalConfig = await readFile(contractConfig, 'utf8');
        await writeFile(
          contractConfig,
          originalConfig + '\ndeps: [buf.build/googleapis/googleapis]\n',
        );
        await expect(target('bundle')).rejects.toThrow(/Missing .*buf[.]lock/);
        await expect(access(join(status, 'buf.lock'))).rejects.toThrow();

        await writeFile(contractConfig, originalConfig);
        await target('lint');
        await writeFile(join(workspace, '.nxignore'), '**/buf.lock\n');
        const lockfile = join(status, 'buf.lock');
        await writeFile(lockfile, 'version: v2\ndeps: []\n');
        await target('lint');
        const repeated = await target('lint');
        expect(repeated.stdout).toMatch(/proto-lint[^\n]*cache/);
        await writeFile(
          lockfile,
          '# Review updated the lockfile\nversion: v2\ndeps: []\n',
        );
        const changedLock = await target('lint');
        expect(changedLock.stdout).not.toMatch(/proto-lint[^\n]*cache/);
        await rm(lockfile);
        await target('lint');
        const launcher = join(workspace, 'node_modules/@bufbuild/buf/bin/buf');
        const originalLauncher = await readFile(launcher);
        await writeFile(
          launcher,
          'throw new Error("Changed tool executable");',
        );
        try {
          await expect(target('lint')).rejects.toThrow(
            /Changed tool executable/,
          );
        } finally {
          await writeFile(launcher, originalLauncher);
        }
        const bufManifest = local.resolve('@bufbuild/buf/package.json');
        const pinnedManifest = await readFile(bufManifest, 'utf8');
        await writeFile(
          bufManifest,
          JSON.stringify({
            ...JSON.parse(pinnedManifest),
            version: '1.75.0',
          }),
        );
        try {
          await expect(target('lint')).rejects.toThrow(
            /Expected Buf 1[.]76[.]0, found package version 1[.]75[.]0/,
          );
        } finally {
          await writeFile(bufManifest, pinnedManifest);
        }

        const native = join(fixture, 'proto');
        await mkdir(native);
        const config = 'version: v2\nmodules:\n  - path: proto\n';
        await writeFile(join(fixture, 'buf.yaml'), config);
        const projectFile = join(fixture, 'project.json');
        const originalProject = {
          name: 'fixture',
          tags: ['team:platform'],
          targets: { existing: { command: 'echo hello' } },
          metadata: { owner: 'platform' },
        };
        await writeFile(projectFile, JSON.stringify(originalProject));
        const sourceFile = join(native, 'types.proto');
        await writeFile(
          sourceFile,
          'syntax = "proto3"; import "missing.proto";',
        );
        const broken = await workspaceDigest(workspace);
        await expect(generate('adopt', '--project=fixture')).rejects.toThrow(
          /imported file does not exist/,
        );
        expect(await workspaceDigest(workspace)).toBe(broken);
        await writeFile(sourceFile, 'syntax = "proto2"; message Legacy {}');
        await expect(generate('adopt', '--project=fixture')).rejects.toThrow(
          /Only proto3/,
        );
        expect(JSON.parse(await readFile(projectFile, 'utf8'))).toEqual(
          originalProject,
        );
        const proto = 'syntax = "proto3"; package acme.v1; message Status {}';
        await writeFile(sourceFile, proto);
        await generate('adopt', '--project=fixture');
        expect(JSON.parse(await readFile(projectFile, 'utf8'))).toEqual({
          ...originalProject,
          metadata: {
            ...originalProject.metadata,
            protobuf: { config: 'buf.yaml' },
          },
        });
        expect(await readFile(sourceFile, 'utf8')).toBe(proto);
        expect(await readFile(join(fixture, 'buf.yaml'), 'utf8')).toBe(config);
        const adopted = await workspaceDigest(workspace);
        await generate('adopt', '--project=fixture');
        expect(await workspaceDigest(workspace)).toBe(adopted);

        const nativePackage = join(workspace, 'native-package');
        await mkdir(nativePackage);
        await writeFile(join(nativePackage, 'buf.yaml'), 'version: v2\n');
        await writeFile(join(nativePackage, 'types.proto'), proto);
        const packageFile = join(nativePackage, 'package.json');
        const packageConfig = {
          name: 'native-package',
          private: true,
          nx: { tags: ['team:platform'], targets: originalProject.targets },
        };
        await writeFile(packageFile, JSON.stringify(packageConfig));
        await generate(
          'adopt',
          '--name=native-package',
          '--directory=native-package',
        );
        await expect(
          access(join(nativePackage, 'project.json')),
        ).rejects.toThrow();
        expect(JSON.parse(await readFile(packageFile, 'utf8'))).toEqual({
          ...packageConfig,
          nx: {
            ...packageConfig.nx,
            metadata: { protobuf: { config: 'buf.yaml' } },
          },
        });
      }
      const { stdout } = await nx(['show', 'projects', '--json']);
      expect(JSON.parse(stdout)).toContain('fixture');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  },
  240_000,
);
