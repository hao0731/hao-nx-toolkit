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
  rename,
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
      // Keep nested task lines and cache markers stable on GitHub Actions.
      NX_SKIP_LOG_GROUPING: 'true',
      FORCE_COLOR: '0',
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
      if (mode === 'tarball') {
        const original = await readFile(nxJson, 'utf8');
        const config = JSON.parse(original);
        await writeFile(
          nxJson,
          JSON.stringify({
            ...config,
            targetDefaults: { 'check-deletions': { continuous: true } },
          }),
        );
        const before = await workspaceDigest(workspace);
        const projects = (await nx(['show', 'projects', '--json'])).stdout;
        await expect(nx(init)).rejects.toThrow(
          /governance.*run to completion/i,
        );
        expect(await workspaceDigest(workspace)).toBe(before);
        expect((await nx(['show', 'projects', '--json'])).stdout).toBe(
          projects,
        );
        await writeFile(nxJson, original);
      }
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
        const beforeCodegenDefaults = await readFile(nxJson, 'utf8');
        const unsafeCodegenDefaults = JSON.parse(beforeCodegenDefaults);
        unsafeCodegenDefaults.targetDefaults = {
          ...unsafeCodegenDefaults.targetDefaults,
          '@hao-nx-toolkit/protobuf:check-generated': { cache: true },
        };
        await writeFile(nxJson, JSON.stringify(unsafeCodegenDefaults));
        try {
          const beforeRejectedCodegen = await workspaceDigest(workspace);
          await expect(
            generate('codegen', ...generatedProject),
          ).rejects.toThrow(/status-go:check-generated.*uncached/);
          expect(await workspaceDigest(workspace)).toBe(beforeRejectedCodegen);
          const graph = await nx(['show', 'projects', '--json']);
          expect(JSON.parse(graph.stdout)).not.toContain('status-go');
        } finally {
          await writeFile(nxJson, beforeCodegenDefaults);
        }
        for (const [mode, override] of [
          ['ephemeral', { inputs: ['{projectRoot}/protobuf.codegen.json'] }],
          ['committed', { outputs: [] }],
          ['ephemeral', { dependsOn: [] }],
          ['committed', { continuous: true, cache: false }],
        ] as const) {
          await writeFile(
            nxJson,
            JSON.stringify({
              ...JSON.parse(beforeCodegenDefaults),
              targetDefaults: { [packageName + ':codegen']: override },
            }),
          );
          const before = await workspaceDigest(workspace);
          await expect(
            generate('codegen', ...generatedProject, '--generatedMode=' + mode),
          ).rejects.toThrow(/status-go:codegen.*retain/);
          expect(await workspaceDigest(workspace)).toBe(before);
          const graph = await nx(['show', 'projects', '--json']);
          expect(JSON.parse(graph.stdout)).not.toContain('status-go');
        }
        await writeFile(
          nxJson,
          JSON.stringify({
            ...JSON.parse(beforeCodegenDefaults),
            targetDefaults: {
              [packageName + ':codegen']: {
                inputs: ['...', '{projectRoot}/extra.txt'],
              },
            },
          }),
        );
        const beforeCodegen = await workspaceDigest(workspace);
        await generate('codegen', ...generatedProject, '--dry-run');
        expect(await workspaceDigest(workspace)).toBe(beforeCodegen);
        await generate('codegen', ...generatedProject);
        const generatedGraph = await nx([
          'show',
          'project',
          'status-go',
          '--json',
        ]);
        expect(
          JSON.parse(generatedGraph.stdout).targets.codegen.inputs,
        ).toContain('{projectRoot}/extra.txt');
        await writeFile(nxJson, beforeCodegenDefaults);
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
                  checkGeneratedTargetName: 'proto-drift',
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
          '--ignoreConfig',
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
        const statusProject = join(status, 'project.json');
        const savedStatusProject = await readFile(statusProject, 'utf8');
        const withInputs = async (name: string, inputs: string[]) => {
          const configuration = JSON.parse(savedStatusProject);
          configuration.targets = {
            ...configuration.targets,
            [name]: { inputs },
          };
          await writeFile(statusProject, JSON.stringify(configuration));
        };
        for (const name of ['proto-image', 'proto-lint', 'format-check']) {
          await withInputs(name, ['{projectRoot}/buf.yaml']);
          await expect(target('bundle')).rejects.toThrow(
            new RegExp(name + '.*retain.*inputs', 'is'),
          );
        }
        expect(await readFile(image)).toEqual(originalImage);
        await withInputs('proto-image', ['...', '!{projectRoot}/**/*']);
        await expect(target('bundle')).rejects.toThrow(
          /proto-image.*retain.*inputs/is,
        );
        await withInputs('proto-image', ['...', '{workspaceRoot}/extra.txt']);
        await target('bundle');
        expect(await readFile(image)).toEqual(originalImage);
        await writeFile(statusProject, savedStatusProject);

        const originalNxConfig = await readFile(nxJson, 'utf8');
        const overrideDefault = async (
          key: string,
          configuration: { inputs?: string[]; cache?: boolean },
        ) => {
          const config = JSON.parse(originalNxConfig);
          config.targetDefaults = {
            ...config.targetDefaults,
            [key]: configuration,
          };
          await writeFile(nxJson, JSON.stringify(config));
        };
        await overrideDefault(packageName + ':bundle', {
          inputs: ['{projectRoot}/buf.yaml'],
        });
        await expect(target('bundle')).rejects.toThrow(
          /proto-image.*retain.*inputs/is,
        );
        await overrideDefault('proto-image', {
          inputs: ['...', '{workspaceRoot}/extra.txt'],
        });
        await target('bundle');
        await overrideDefault('format', { cache: true });
        await expect(target('format')).rejects.toThrow(/format.*uncached/is);
        await writeFile(nxJson, originalNxConfig);
        const governanceProject = join(
          workspace,
          'protobuf-governance/project.json',
        );
        const savedGovernance = await readFile(governanceProject, 'utf8');
        for (const override of [{ cache: true }, { continuous: true }]) {
          const overriddenGovernance = JSON.parse(savedGovernance);
          Object.assign(
            overriddenGovernance.targets['check-deletions'],
            override,
          );
          await writeFile(
            governanceProject,
            JSON.stringify(overriddenGovernance),
          );
          const changed = await workspaceDigest(workspace);
          await expect(nx(['show', 'projects', '--json'])).rejects.toThrow(
            /check-deletions.*uncached and run to completion/is,
          );
          await expect(nx(init)).rejects.toThrow(
            /check-deletions.*uncached and run to completion/is,
          );
          expect(await workspaceDigest(workspace)).toBe(changed);
        }
        await writeFile(governanceProject, savedGovernance);
        const baselineFile = 'reference.binpb';
        await writeFile(join(workspace, baselineFile), originalImage);
        const breaking = (...options: string[]) =>
          nx([
            'run',
            'status-api:breaking',
            '--output-style=static',
            ...options,
          ]);
        await breaking(
          '--baselineFile=' + baselineFile,
          '--format=json',
          '--reportFile=compatibility.json',
        );
        expect(
          JSON.parse(
            await readFile(join(workspace, 'compatibility.json'), 'utf8'),
          ),
        ).toMatchObject({
          protocol: 'protobuf',
          project: 'status-api',
          status: 'pass',
        });
        // Compare a committed contract against the same image and current changes.
        const git = (...args: string[]) => run('git', args);
        await generate('contract', '--name=retired-api');
        const retired = join(
          workspace,
          'contracts/protobuf/retired-api/project.json',
        );
        const retiredConfig = await readFile(retired, 'utf8');
        await git('init', '-q');
        await git('add', '-f', '--', 'nx.json', 'contracts');
        await git(
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.test',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-qm',
          'Baseline',
        );
        const visibilityRoot = join(workspace, 'visibility');
        const nativeRoot = join(visibilityRoot, 'native');
        await mkdir(nativeRoot, { recursive: true });
        await writeFile(join(nativeRoot, 'buf.yaml'), 'version: v2\n');
        await writeFile(
          join(nativeRoot, 'sample.proto'),
          'syntax = "proto3"; package example.v1; message Sample {}\n',
        );
        const visibilityCases = [
          [
            'contract',
            'visibility-contract',
            'visibility/contract',
            'proto-image',
          ],
          ['adopt', 'visibility-adopt', 'visibility/native', 'proto-image'],
          ['codegen', 'visibility-codegen', 'visibility/stubs', 'codegen'],
        ] as const;
        const createVisibilityProject = (
          [generator, name, root]: (typeof visibilityCases)[number],
          ...options: string[]
        ) =>
          generate(
            generator,
            '--name=' + name,
            '--directory=' + root,
            ...(generator === 'codegen'
              ? ['--contract=status-api', '--preset=go-grpc']
              : []),
            ...options,
          );
        const visibilityConfig = await readFile(nxJson, 'utf8');
        for (const kind of ['.nxignore', '.gitignore', 'scope']) {
          const rule = join(workspace, kind);
          if (kind === 'scope') {
            const config = JSON.parse(visibilityConfig);
            config.plugins[0].exclude = ['visibility/**'];
            await writeFile(nxJson, JSON.stringify(config));
          } else {
            await writeFile(rule, 'visibility/**\n');
          }
          try {
            const graph = (await nx(['show', 'projects', '--json'])).stdout;
            const staged = (await git('ls-files', '-s')).stdout;
            const before = await workspaceDigest(workspace);
            for (const project of visibilityCases) {
              for (const options of [['--dry-run'], []]) {
                await expect(
                  createVisibilityProject(project, ...options),
                ).rejects.toThrow(/prospective Nx graph failed/);
                expect(await workspaceDigest(workspace)).toBe(before);
                expect((await git('ls-files', '-s')).stdout).toBe(staged);
                expect((await nx(['show', 'projects', '--json'])).stdout).toBe(
                  graph,
                );
              }
            }
          } finally {
            if (kind === 'scope') await writeFile(nxJson, visibilityConfig);
            else await rm(rule);
          }
        }
        for (const project of visibilityCases) {
          const [generator, name, root, target] = project;
          await createVisibilityProject(project);
          const { stdout } = await nx(['show', 'project', name, '--json']);
          expect(JSON.parse(stdout)).toMatchObject({
            name,
            root,
            targets: {
              [target]: {
                executor:
                  packageName +
                  ':' +
                  (generator === 'codegen' ? 'codegen' : 'bundle'),
              },
            },
          });
        }
        await rm(visibilityRoot, { recursive: true });
        const activeNx = await readFile(nxJson, 'utf8');
        const dormantNx = JSON.parse(activeNx);
        delete dormantNx.plugins;
        const plainInit = init.filter(
          (argument) => argument !== '--governance',
        );
        await writeFile(
          nxJson,
          JSON.stringify({
            ...dormantNx,
            targetDefaults: {
              [packageName + ':bundle']: { inputs: [] },
            },
          }),
        );
        const dormantBytes = await workspaceDigest(workspace);
        const dormantIndex = (await git('ls-files', '-s')).stdout;
        const dormantGraph = (await nx(['show', 'projects', '--json'])).stdout;
        for (const args of [plainInit, [...plainInit, '--dry-run'], init]) {
          await expect(nx(args)).rejects.toThrow(/prospective Nx graph failed/);
          expect(await workspaceDigest(workspace)).toBe(dormantBytes);
          expect((await git('ls-files', '-s')).stdout).toBe(dormantIndex);
          expect((await nx(['show', 'projects', '--json'])).stdout).toBe(
            dormantGraph,
          );
        }
        await writeFile(nxJson, JSON.stringify(dormantNx));
        await nx(plainInit);
        expect(JSON.parse(await readFile(nxJson, 'utf8')).plugins).toEqual([
          { plugin: packageName },
        ]);
        const reactivated = await workspaceDigest(workspace);
        await nx(init);
        expect(await workspaceDigest(workspace)).toBe(reactivated);
        await writeFile(nxJson, activeNx);
        const { stdout: baselineSha } = await git('rev-parse', 'HEAD');
        const { stdout: beforeIndex } = await git('write-tree');
        await breaking('--against=' + baselineSha);
        const incompatible = importing.replace('string status', 'int32 status');
        await writeFile(source, incompatible);
        for (const option of [
          '--baselineFile=' + baselineFile,
          '--against=' + baselineSha,
        ]) {
          await expect(breaking(option)).rejects.toThrow(/FIELD_SAME_TYPE/);
        }
        const retiredProject = JSON.parse(retiredConfig);
        const retiredSource = join(dirname(retired), 'proto/api/v1/api.proto');
        const retiredProto = await readFile(retiredSource, 'utf8');
        retiredProject.metadata.protobuf.breaking = {
          policy: { mode: 'warn' },
        };
        await writeFile(retired, JSON.stringify(retiredProject));
        await writeFile(
          retiredSource,
          retiredProto.replace('string status', 'int32 status'),
        );

        const pairedCheck = (...flags: string[]) =>
          nx([
            'run-many',
            '-t',
            'breaking',
            '-p',
            'status-api',
            'retired-api',
            '--parallel=2',
            '--output-style=static',
            '--against=' + baselineSha,
            '--format=json',
            ...flags,
          ]);
        await expect(
          pairedCheck(
            '--reportFile=dist/reports/{protocol}/{projectName}.json',
          ),
        ).rejects.toThrow(/FIELD_SAME_TYPE/);
        for (const [project, mode, decision, success] of [
          ['status-api', 'enforce', 'fail', false],
          ['retired-api', 'warn', 'warn', true],
        ] as const) {
          const report = JSON.parse(
            await readFile(
              join(workspace, 'dist/reports/protobuf', project + '.json'),
              'utf8',
            ),
          );
          expect(report).toMatchObject({
            protocol: 'protobuf',
            project,
            baseline: baselineSha,
            revision: baselineSha,
            engine: { name: 'buf', version: '1.76.0' },
            policy: { mode },
            status: 'breaking',
            decision,
            success,
            findings: expect.arrayContaining([
              expect.objectContaining({
                action: decision,
                classification: 'breaking',
                ruleId: 'FIELD_SAME_TYPE',
                severity: 'error',
                native: expect.objectContaining({ type: 'FIELD_SAME_TYPE' }),
              }),
            ]),
          });
        }
        expect(
          (await breaking('--against=' + baselineSha, '--policy.mode=warn'))
            .stdout,
        ).toMatch(
          new RegExp(
            `protobuf:status-api: breaking against ${baselineSha} \\(decision: warn, policy: warn\\).*FIELD_SAME_TYPE`,
            's',
          ),
        );
        await expect(
          pairedCheck('--policy.mode=warn', '--reportFile=shared-report.json'),
        ).rejects.toThrow(
          /Cannot write reportFile \\"shared-report\.json\\"\..*another project's report/s,
        );
        expect(
          JSON.parse(
            await readFile(join(workspace, 'shared-report.json'), 'utf8'),
          ),
        ).toMatchObject({
          baseline: baselineSha,
          decision: 'warn',
          success: true,
        });
        await writeFile(retired, retiredConfig);
        await writeFile(retiredSource, retiredProto);

        await writeFile(source, importing);
        await writeFile(
          importFile,
          detail.replace('string value', 'int32 value'),
        );
        const importedReport = 'historical-import.json';
        await expect(
          breaking(
            '--against=' + baselineSha,
            '--format=json',
            '--reportFile=' + importedReport,
          ),
        ).rejects.toThrow(/FIELD_SAME_TYPE/);
        expect(
          JSON.parse(await readFile(join(workspace, importedReport), 'utf8')),
        ).toMatchObject({
          baseline: baselineSha,
          status: 'breaking',
          findings: expect.arrayContaining([
            expect.objectContaining({
              ruleId: 'FIELD_SAME_TYPE',
              location: expect.stringMatching(/detail\.proto:/),
            }),
          ]),
        });
        await writeFile(
          importFile,
          detail.replace(
            'string value = 1;',
            'string value = 1 [deprecated = true];',
          ),
        );
        await breaking('--against=' + baselineSha);
        for (const [replacement, rule] of [
          ['string renamed = 1;', /FIELD_SAME_NAME/],
          ['reserved 1; reserved "value";', /FIELD_NO_DELETE/],
        ] as const) {
          await writeFile(
            importFile,
            detail.replace('string value = 1;', replacement),
          );
          await expect(breaking('--against=' + baselineSha)).rejects.toThrow(
            rule,
          );
        }
        await writeFile(importFile, detail);
        expect((await git('write-tree')).stdout).toBe(beforeIndex);
        expect((await git('rev-parse', 'HEAD')).stdout).toBe(baselineSha);
        await writeFile(source, importing);
        const governanceTask = (...options: string[]) =>
          nx([
            'run',
            'protobuf-governance:check-deletions',
            '--output-style=static',
            '--against=' + baselineSha,
            ...options,
          ]);
        await governanceTask();
        const beforeWorkspaceWarn = await readFile(nxJson, 'utf8');
        const workspaceWarn = JSON.parse(beforeWorkspaceWarn);
        workspaceWarn.plugins[0].options.breaking = {
          policy: { mode: 'warn' },
        };
        await writeFile(nxJson, JSON.stringify(workspaceWarn));
        const governedConfig = join(status, 'buf.yaml');
        const governedRules = await readFile(governedConfig, 'utf8');
        for (const [original, replacement] of [
          ['FILE', 'WIRE_JSON'],
          ['STANDARD', 'MINIMAL'],
        ]) {
          await writeFile(
            governedConfig,
            governedRules.replace(original, replacement),
          );
          try {
            await expect(governanceTask()).rejects.toThrow(
              /BUF_POLICY_CHANGED/,
            );
          } finally {
            await writeFile(governedConfig, governedRules);
          }
        }
        const scanConfig = await readFile(nxJson, 'utf8');
        const scoped = JSON.parse(scanConfig);
        scoped.plugins[0].include = ['contracts/**'];
        await writeFile(nxJson, JSON.stringify(scoped));
        try {
          await expect(governanceTask()).rejects.toThrow(
            /PROTOBUF_SCOPE_CHANGED/,
          );
        } finally {
          await writeFile(nxJson, scanConfig);
        }
        const nxIgnore = join(workspace, '.nxignore');
        await writeFile(nxIgnore, '**/unrelated.proto\n');
        try {
          await expect(governanceTask()).rejects.toThrow(
            /PROTOBUF_SCOPE_CHANGED/,
          );
        } finally {
          await rm(nxIgnore);
        }
        delete retiredProject.metadata.protobuf.breaking;
        await writeFile(
          retired,
          JSON.stringify({ ...retiredProject, metadata: {} }),
        );
        await expect(governanceTask()).rejects.toThrow(
          /PROTOBUF_CONTRACT_REMOVED/,
        );
        await writeFile(retired, retiredConfig);
        await writeFile(nxJson, beforeWorkspaceWarn);
        const compareGit = () => breaking('--against=' + baselineSha);
        await writeFile(
          source,
          importing.replace(
            'string status = 1;',
            'string status = 1; optional string hint = 2;',
          ),
        );
        await compareGit();
        // Keep the service valid while removing the historical RPC.
        await writeFile(source, importing.replaceAll('GetStatus', 'Lookup'));
        await expect(compareGit()).rejects.toThrow(/RPC_NO_DELETE/);
        await writeFile(source, importing);
        await writeFile(nxJson, JSON.stringify(workspaceWarn));
        await expect(
          breaking('--against=unreachable-baseline-ref'),
        ).rejects.toThrow(/git fetch/);
        await writeFile(join(workspace, 'bad.binpb'), 'damaged image');
        await expect(breaking('--baselineFile=bad.binpb')).rejects.toThrow(
          /replace the baselineFile/,
        );
        await expect(
          breaking('--against=' + baselineSha, '--reportFile=nx.json'),
        ).rejects.toThrow(/Cannot write reportFile "nx.json"/);
        await writeFile(nxJson, beforeWorkspaceWarn);
        await expect(
          breaking(
            '--baselineFile=' + baselineFile,
            '--against=' + baselineSha,
          ),
        ).rejects.toThrow(/Use baselineFile alone/);

        // Move a ref to an earlier comparison's incompatible input and restore the worktree.
        await git('branch', 'comparison', baselineSha);
        await breaking('--against=comparison');
        await writeFile(source, incompatible);
        await git('add', '--', 'contracts/status api');
        await git(
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.test',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-qm',
          'Changed field type',
        );
        const { stdout: changedSha } = await git('rev-parse', 'HEAD');
        await git('branch', '-f', 'comparison', changedSha);
        await writeFile(source, importing);
        await expect(breaking('--against=comparison')).rejects.toThrow(
          /FIELD_SAME_TYPE/,
        );

        const policyFile = join(status, 'buf.yaml');
        const originalPolicy = await readFile(policyFile, 'utf8');
        await writeFile(policyFile, originalPolicy.replace('FILE', 'WIRE'));
        await expect(compareGit()).rejects.toThrow(/BUF_POLICY_CHANGED/);
        await writeFile(
          policyFile,
          originalPolicy.replace('FILE', 'WIRE_JSON'),
        );
        await git('add', '--', 'contracts/status api');
        await git(
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.test',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-qm',
          'Use WIRE_JSON for status API',
        );
        const { stdout: wireBaseline } = await git('rev-parse', 'HEAD');
        await writeFile(
          importFile,
          detail.replace('string value = 1;', 'reserved 1; reserved "value";'),
        );
        await breaking('--against=' + wireBaseline);
        await writeFile(policyFile, originalPolicy);
        await writeFile(importFile, detail);

        // A metadata removal cannot be disguised as an unrelated addition.
        await generate('contract', '--name=new-api');
        const newApi = () =>
          nx([
            'run',
            'new-api:breaking',
            '--output-style=static',
            '--against=' + baselineSha,
            '--onMissingBaseline=skip-new',
            '--format=json',
            '--reportFile=new-api.json',
          ]);
        await newApi();
        expect(
          JSON.parse(await readFile(join(workspace, 'new-api.json'), 'utf8')),
        ).toMatchObject({
          baseline: baselineSha,
          status: 'skipped-new',
          decision: 'pass',
          success: true,
          findings: [],
        });
        await writeFile(
          retired,
          JSON.stringify({ ...retiredProject, metadata: {} }),
        );
        await expect(newApi()).rejects.toThrow(
          /Missing historical contracts: retired-api/,
        );
        await writeFile(retired, retiredConfig);

        const shallow = join(workspace, 'shallow.git');
        await git(
          'clone',
          '--quiet',
          '--bare',
          '--depth=1',
          '--no-local',
          workspace,
          shallow,
        );
        env.GIT_DIR = shallow;
        try {
          await expect(compareGit()).rejects.toThrow(/shallow clone/);
        } finally {
          delete env.GIT_DIR;
          await rm(shallow, { recursive: true });
        }
        const bufPackage = join(workspace, 'node_modules/@bufbuild/buf');
        await rename(bufPackage, bufPackage + '-hidden');
        try {
          await expect(compareGit()).rejects.toThrow(
            /Buf 1\.76\.0 is unavailable/,
          );
        } finally {
          await rename(bufPackage + '-hidden', bufPackage);
        }

        const retiredRoot = dirname(retired);
        const movedRoot = join(workspace, 'contracts/protobuf/renamed-api');
        await rename(retiredRoot, movedRoot);
        const movedManifest = join(movedRoot, 'project.json');
        const movedProject = { ...retiredProject, name: 'renamed-api' };
        await writeFile(movedManifest, JSON.stringify(movedProject));
        await expect(governanceTask()).rejects.toThrow(
          /PROTOBUF_CONTRACT_REMOVED/,
        );
        const renames = { 'retired-api': 'renamed-api' };
        const governanceFile = join(
          workspace,
          'protobuf-governance/project.json',
        );
        const priorGovernance = await readFile(governanceFile, 'utf8');
        governance.targets['check-deletions'].options = { renames };
        await writeFile(governanceFile, JSON.stringify(governance));
        await governanceTask();
        await writeFile(
          movedManifest,
          JSON.stringify({
            ...movedProject,
            targets: { breaking: { options: { renames } } },
          }),
        );
        await nx([
          'run',
          'renamed-api:breaking',
          '--output-style=static',
          '--against=' + baselineSha,
          '--baselineEntry=contracts/protobuf/retired-api',
        ]);
        const movedSource = join(movedRoot, 'proto/api/v1/api.proto');
        const movedProto = await readFile(movedSource, 'utf8');
        await writeFile(
          movedSource,
          movedProto.replace('string status', 'int32 status'),
        );
        await expect(governanceTask()).rejects.toThrow(/FIELD_SAME_TYPE/);
        await writeFile(
          movedManifest,
          JSON.stringify({
            ...movedProject,
            metadata: {
              ...movedProject.metadata,
              protobuf: {
                ...movedProject.metadata.protobuf,
                breaking: { policy: { mode: 'warn' } },
              },
            },
            targets: { breaking: { options: { renames } } },
          }),
        );
        const renamedGovernanceReport = 'renamed-governance.json';
        const checkRenamedGovernance = () =>
          governanceTask(
            '--format=json',
            '--reportFile=' + renamedGovernanceReport,
          );
        const readRenamedGovernance = async () =>
          JSON.parse(
            await readFile(join(workspace, renamedGovernanceReport), 'utf8'),
          );
        const renamedFinding = {
          project: 'renamed-api',
          policy: { mode: 'warn', source: 'current' },
          ruleId: 'FIELD_SAME_TYPE',
          classification: 'breaking',
          action: 'warn',
          location: expect.stringMatching(/^renamed-api:.*api\.proto:/),
        };
        await checkRenamedGovernance();
        expect(await readRenamedGovernance()).toMatchObject({
          baseline: baselineSha,
          status: 'breaking',
          decision: 'warn',
          success: true,
          findings: [renamedFinding],
        });
        await writeFile(
          governedConfig,
          governedRules.replace('STANDARD', 'MINIMAL'),
        );
        try {
          await expect(checkRenamedGovernance()).rejects.toThrow(
            /BUF_POLICY_CHANGED/,
          );
          expect(await readRenamedGovernance()).toMatchObject({
            baseline: baselineSha,
            status: 'review-required',
            decision: 'fail',
            success: false,
            findings: expect.arrayContaining([
              expect.objectContaining(renamedFinding),
              expect.objectContaining({
                project: 'status-api',
                ruleId: 'BUF_POLICY_CHANGED',
                classification: 'review-required',
                action: 'fail',
              }),
            ]),
          });
        } finally {
          await writeFile(governedConfig, governedRules);
        }
        await writeFile(governanceFile, priorGovernance);
        await rename(movedRoot, retiredRoot);
        await writeFile(retired, retiredConfig);
        await writeFile(
          join(retiredRoot, 'proto/api/v1/api.proto'),
          movedProto,
        );

        // A CLI artifact replaces the workspace's Git baseline source.
        const baselineConfig = JSON.parse(await readFile(nxJson, 'utf8'));
        baselineConfig.plugins[0].options.breaking = {
          against: 'nonexistent-configured-baseline',
        };
        await writeFile(nxJson, JSON.stringify(baselineConfig));
        await expect(breaking()).rejects.toThrow(
          /nonexistent-configured-baseline/,
        );
        await breaking('--baselineFile=' + baselineFile);
        delete baselineConfig.plugins[0].options.breaking;
        await writeFile(nxJson, JSON.stringify(baselineConfig));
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

        const bracketRoot = 'libs/stubs [v1]';
        await generate(
          'codegen',
          '--contract=status-api',
          '--name=bracket-stubs',
          '--preset=go-grpc',
          '--directory=' + bracketRoot,
        );
        const runBracketStubs = () =>
          nx(['run', 'bracket-stubs:codegen', '--output-style=static']);
        const bracketOutput = join(workspace, bracketRoot, 'generated');
        const sibling = join(workspace, 'libs/stubs v1/generated/keep.txt');
        await mkdir(dirname(sibling), { recursive: true });
        await writeFile(sibling, 'handwritten sibling');
        await runBracketStubs();
        const bracketDigest = await workspaceDigest(bracketOutput);
        await writeFile(sibling, 'updated handwritten sibling');
        await rm(bracketOutput, { recursive: true });
        expect((await runBracketStubs()).stdout).toMatch(
          /bracket-stubs:codegen[^\n]*\[(?:local|remote) cache\]/,
        );
        expect(await workspaceDigest(bracketOutput)).toBe(bracketDigest);
        expect(await readFile(sibling, 'utf8')).toBe(
          'updated handwritten sibling',
        );

        const drift = () =>
          nx(['run', 'status-go:proto-drift', '--output-style=static']);
        await drift();
        const generatedMessage = join(stubs, 'api.pb.go');
        const generatedBytes = await readFile(generatedMessage);
        await writeFile(
          generatedMessage,
          Buffer.concat([generatedBytes, Buffer.from('// edited')]),
        );
        const dirtyOutput = await workspaceDigest(generatedOutput);
        const gitIndex = (await run('git', ['ls-files', '-s'])).stdout;
        const beforeDriftDefaults = await readFile(nxJson, 'utf8');
        const driftExecutor = '@hao-nx-toolkit/protobuf:check-generated';
        const unsafeDriftDefaults = [
          { cache: true, inputs: ['{projectRoot}/protobuf.codegen.json'] },
          { outputs: ['{projectRoot}/generated'] },
          { dependsOn: ['...', 'codegen'] },
          { continuous: true },
        ];
        try {
          for (const override of unsafeDriftDefaults) {
            const config = JSON.parse(beforeDriftDefaults);
            config.targetDefaults = {
              ...config.targetDefaults,
              [driftExecutor]: override,
            };
            await writeFile(nxJson, JSON.stringify(config));
            await expect(drift()).rejects.toThrow(
              /status-(?:go|custom):proto-drift must retain the Protobuf drift executor/,
            );
            expect(await workspaceDigest(generatedOutput)).toBe(dirtyOutput);
            expect((await run('git', ['ls-files', '-s'])).stdout).toBe(
              gitIndex,
            );
          }
        } finally {
          await writeFile(nxJson, beforeDriftDefaults);
        }
        await expect(drift()).rejects.toThrow(/modified.*api[.]pb[.]go/i);
        expect(await workspaceDigest(generatedOutput)).toBe(dirtyOutput);
        expect((await run('git', ['ls-files', '-s'])).stdout).toBe(gitIndex);
        await rm(generatedMessage);
        await expect(drift()).rejects.toThrow(/missing.*api[.]pb[.]go/i);
        await writeFile(generatedMessage, generatedBytes);
        const unexpected = join(stubs, 'extra.txt');
        await writeFile(unexpected, 'preserve');
        await expect(drift()).rejects.toThrow(/extra.*extra[.]txt/i);
        expect(await readFile(unexpected, 'utf8')).toBe('preserve');
        await rm(unexpected);
        await writeFile(source, canonical);
        await rm(importFile);
        try {
          await expect(drift()).rejects.toThrow(/extra.*detail[.]pb[.]go/i);
        } finally {
          await writeFile(source, importing);
          await writeFile(importFile, detail);
        }
        await drift();

        const consumerRoot = join(workspace, 'consumer');
        await mkdir(consumerRoot);
        const consumerFile = join(consumerRoot, 'project.json');
        const consumer = {
          name: 'consumer',
          targets: {
            build: {
              executor: 'nx:run-commands',
              options: { command: 'node consumer/read-generated.cjs' },
            },
          },
        };
        await writeFile(consumerFile, JSON.stringify(consumer));
        await writeFile(
          join(consumerRoot, 'read-generated.cjs'),
          'process.stdout.write(require("node:fs").readFileSync("libs/generated/protobuf/status-ephemeral/generated/corp/status/v1/detail.pb.go", "utf8"));',
        );
        const consumerDefaults = await readFile(nxJson, 'utf8');
        const withBuildDefaults = JSON.parse(consumerDefaults);
        withBuildDefaults.targetDefaults = {
          build: { cache: true, inputs: ['default', { env: 'P08_CONSUMER' }] },
        };
        await writeFile(nxJson, JSON.stringify(withBuildDefaults));
        await generate(
          'codegen',
          '--contract=status-api',
          '--name=status-ephemeral',
          '--preset=go-grpc',
          '--generatedMode=ephemeral',
        );
        const ephemeralRoot = join(
          workspace,
          'libs/generated/protobuf/status-ephemeral',
        );
        const ephemeralProject = JSON.parse(
          (await nx(['show', 'project', 'status-ephemeral', '--json'])).stdout,
        );
        expect(ephemeralProject.targets).not.toHaveProperty('proto-drift');
        expect(await readFile(join(ephemeralRoot, '.gitignore'), 'utf8')).toBe(
          '/generated/\n',
        );
        const connect = (...args: string[]) =>
          generate(
            'connect',
            '--consumer=consumer',
            '--generated=status-ephemeral',
            ...args,
          );
        await connect('--targets=build', '--dry-run');
        expect(JSON.parse(await readFile(consumerFile, 'utf8'))).toEqual(
          consumer,
        );
        await expect(connect('--targets=build,missing')).rejects.toThrow(
          /missing/,
        );
        expect(JSON.parse(await readFile(consumerFile, 'utf8'))).toEqual(
          consumer,
        );
        await connect('--targets=build');
        const connected = await readFile(consumerFile, 'utf8');
        await connect('--targets=build');
        expect(await readFile(consumerFile, 'utf8')).toBe(connected);
        const resolvedConsumer = JSON.parse(
          (await nx(['show', 'project', 'consumer', '--json'])).stdout,
        );
        expect(resolvedConsumer.targets.build).toMatchObject(
          consumer.targets.build,
        );
        expect(resolvedConsumer.targets.build.inputs).toContainEqual({
          env: 'P08_CONSUMER',
        });
        expect(resolvedConsumer.implicitDependencies).toContain(
          'status-ephemeral',
        );
        const ignoredOutput =
          'libs/generated/protobuf/status-ephemeral/generated/corp/status/v1/detail.pb.go';
        expect((await git('check-ignore', ignoredOutput)).stdout).toBe(
          ignoredOutput,
        );
        await expect(access(join(workspace, ignoredOutput))).rejects.toThrow();
        const clone = await mkdtemp(join(tmpdir(), 'protobuf-clean-consumer-'));
        try {
          await git(
            'add',
            '-f',
            '--',
            'package.json',
            'package-lock.json',
            'protobuf.tgz',
            'nx.json',
            'contracts/status api',
            'consumer',
            'libs/generated/protobuf/status-ephemeral',
          );
          await git(
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=fixture@example.test',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '-qm',
            'Tracked consumer and generator configuration',
          );
          await git('clone', '--quiet', '--no-local', workspace, clone);
          await expect(access(join(clone, ignoredOutput))).rejects.toThrow();
          await expect(access(join(clone, '.nx'))).rejects.toThrow();
          await expect(access(join(clone, 'dist'))).rejects.toThrow();
          await run('npm', ['ci', '--no-audit', '--no-fund'], clone);
          const cloneRequire = createRequire(join(clone, 'package.json'));
          expect(cloneRequire('nx/package.json').version).toBe(nxVersion);
          const result = await run(
            process.execPath,
            [
              cloneRequire.resolve('nx/bin/nx.js'),
              'run',
              'consumer:build',
              '--output-style=static',
            ],
            clone,
          );
          expect(result.stdout).toMatch(/Value\s+string/);
          expect(await readFile(join(clone, ignoredOutput), 'utf8')).toMatch(
            /Value\s+string/,
          );
        } finally {
          await rm(clone, { recursive: true, force: true });
        }
        const buildConsumer = () =>
          nx(['run', 'consumer:build', '--output-style=static']);
        expect((await buildConsumer()).stdout).toMatch(/Value\s+string/);
        expect((await buildConsumer()).stdout).toMatch(
          /consumer:build[^\n]*cache/,
        );
        await writeFile(
          importFile,
          detail.replace('string value', 'int32 value'),
        );
        try {
          const changed = await buildConsumer();
          expect(changed.stdout).toMatch(/Value\s+int32/);
          expect(changed.stdout).not.toMatch(/consumer:build[^\n]*cache/);
        } finally {
          await writeFile(importFile, detail);
          await writeFile(nxJson, consumerDefaults);
        }

        const consumerWithTest = JSON.parse(
          await readFile(consumerFile, 'utf8'),
        );
        consumerWithTest.targets.test = consumer.targets.build;
        await writeFile(consumerFile, JSON.stringify(consumerWithTest));
        await expect(
          generate(
            'codegen',
            '--contract=status-api',
            '--name=missing-consumer-output',
            '--preset=go-grpc',
            '--consumer=missing-consumer',
          ),
        ).rejects.toThrow(/missing-consumer/);
        await expect(
          access(
            join(workspace, 'libs/generated/protobuf/missing-consumer-output'),
          ),
        ).rejects.toThrow();
        const scaffoldConnected = () =>
          generate(
            'codegen',
            '--contract=status-api',
            '--name=status-linked',
            '--preset=go-grpc',
            '--consumer=consumer',
          );
        await scaffoldConnected();
        const linked = (await nx(['show', 'project', 'consumer', '--json']))
          .stdout;
        expect(JSON.parse(linked).targets.test.dependsOn).toContainEqual({
          projects: ['status-linked'],
          target: 'codegen',
          params: 'ignore',
        });
        await scaffoldConnected();
        expect(
          (await nx(['show', 'project', 'consumer', '--json'])).stdout,
        ).toBe(linked);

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

        const inventoryExample = join(repository, 'examples/protobuf-only');
        await generate('contract', '--name=inventory-rpc');
        const inventoryProto = join(
          workspace,
          'contracts/protobuf/inventory-rpc/proto',
        );
        await rm(inventoryProto, { recursive: true });
        await mkdir(join(inventoryProto, 'shop/inventory/v1'), {
          recursive: true,
        });
        await writeFile(
          join(inventoryProto, 'shop/inventory/v1/inventory.proto'),
          await readFile(join(inventoryExample, 'inventory.proto')),
        );
        const rpcRuntime = join(workspace, 'inventory-runtime');
        const rpcGoRoot =
          'inventory-runtime/libs/generated/protobuf/inventory-rpc-go';
        await generate(
          'codegen',
          '--contract=inventory-rpc',
          '--name=inventory-rpc-go',
          '--preset=go-grpc',
          '--directory=' + rpcGoRoot,
        );
        for (const name of ['go.mod', 'go.sum', 'inventory_test.go']) {
          await writeFile(
            join(rpcRuntime, name),
            await readFile(join(inventoryExample, name)),
          );
        }
        if (process.env.TOOLKIT_E2E_JAVA_GRPC === '1') {
          await generate(
            'codegen',
            '--contract=inventory-rpc',
            '--name=inventory-rpc-java',
            '--preset=java-grpc',
          );
          await nx([
            'run-many',
            '-t',
            'codegen',
            '-p',
            'inventory-rpc-go,inventory-rpc-java',
            '--output-style=static',
          ]);
          const classpath = (
            await readFile(join(workspace, 'java-classpath.txt'), 'utf8')
          ).trim();
          const classes = join(rpcRuntime, 'java-classes');
          const javaRoot = join(
            workspace,
            'libs/generated/protobuf/inventory-rpc-java/generated',
          );
          const javaSources = await Promise.all(
            ['messages', 'grpc'].map(async (part) => {
              const dir = join(javaRoot, part, 'com/example/shop/inventory/v1');
              return (await readdir(dir))
                .filter((file) => file.endsWith('.java'))
                .map((file) => join(dir, file));
            }),
          );
          await mkdir(classes);
          await run('javac', [
            '-cp',
            classpath,
            '-d',
            classes,
            ...javaSources.flat(),
            join(inventoryExample, 'InventoryClient.java'),
          ]);
          env.INVENTORY_JAVA_CLASSPATH = classes + delimiter + classpath;
        } else {
          await nx([
            'run',
            'inventory-rpc-go:codegen',
            '--output-style=static',
          ]);
        }
        const inventoryRpc = await run(
          'go',
          ['test', '-mod=readonly', '-count=1', '-v', '.'],
          rpcRuntime,
        );
        for (const language of env.INVENTORY_JAVA_CLASSPATH
          ? ['Go', 'Java']
          : ['Go']) {
          for (const scenario of [
            'EC01',
            'EC01-other-id',
            'EC02',
            'EC03',
            'EC03-negative',
          ]) {
            expect(inventoryRpc.stdout).toContain(
              `--- PASS: TestGeneratedInventoryRPC/${language}/${scenario} (`,
            );
          }
        }
        delete env.INVENTORY_JAVA_CLASSPATH;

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
        const sourceIgnore = join(workspace, '.nxignore');
        await writeFile(sourceIgnore, '**/detail.proto\n');
        try {
          await target('bundle');
          expect((await target('bundle')).stdout).toMatch(
            /proto-image[^\n]*cache/,
          );
          await writeFile(
            importFile,
            detail.replace('string value', 'int32 value'),
          );
          const changedImage = await target('bundle');
          expect(changedImage.stdout).not.toMatch(/proto-image[^\n]*cache/);
          expect(await readFile(image)).not.toEqual(originalImage);
        } finally {
          await writeFile(importFile, detail);
          await rm(sourceIgnore);
        }
        await target('bundle');
        await rm(importFile);
        const diagnose = () => generate('doctor');
        const doctorBefore = await workspaceDigest(workspace);
        const missingImport = await diagnose();
        expect(missingImport.stdout + missingImport.stderr).toContain(
          'imported file does not exist',
        );
        expect(await workspaceDigest(workspace)).toBe(doctorBefore);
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
        const missingLock = await diagnose();
        expect(missingLock.stdout + missingLock.stderr).toMatch(
          /Missing .*buf[.]lock/,
        );

        const manualOutput = join(generatedRoot, 'generated/manual.go');
        await writeFile(manualOutput, 'package manual');
        try {
          const beforeDoctor = await workspaceDigest(workspace);
          const outputConflict = await diagnose();
          expect(outputConflict.stdout + outputConflict.stderr).toContain(
            'manual.go',
          );
          expect(await workspaceDigest(workspace)).toBe(beforeDoctor);
        } finally {
          await rm(manualOutput);
        }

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
          targets: {
            existing: { command: 'echo hello' },
            lint: { command: 'echo retained' },
          },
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
        await writeFile(
          projectFile,
          JSON.stringify({
            ...originalProject,
            targets: {
              ...originalProject.targets,
              'proto-lint': { command: 'echo retained' },
            },
          }),
        );
        const conflict = await workspaceDigest(workspace);
        await expect(generate('adopt', '--project=fixture')).rejects.toThrow(
          /rename Protobuf target "proto-lint"/,
        );
        expect(await workspaceDigest(workspace)).toBe(conflict);
        await writeFile(projectFile, JSON.stringify(originalProject));

        const beforeAdoptionDefaults = await readFile(nxJson, 'utf8');
        const configureAdoptionDefaults = async (targetDefaults: object) => {
          await writeFile(
            nxJson,
            JSON.stringify({
              ...JSON.parse(beforeAdoptionDefaults),
              targetDefaults,
            }),
          );
        };
        const unsafe = {
          filter: { projects: ['fixture'] },
          inputs: ['{projectRoot}/buf.yaml'],
        };
        const additive = {
          filter: { projects: ['fixture'] },
          inputs: ['...', '{projectRoot}/project.json'],
        };
        for (const defaults of [
          { [packageName + ':bundle']: [unsafe], 'proto-image': [additive] },
          { 'proto-image': [unsafe] },
        ]) {
          await configureAdoptionDefaults(defaults);
          const before = await workspaceDigest(workspace);
          await expect(generate('adopt', '--project=fixture')).rejects.toThrow(
            /proto-image.*retain.*inputs/i,
          );
          expect(await workspaceDigest(workspace)).toBe(before);
          const { stdout } = await nx(['show', 'project', 'fixture', '--json']);
          expect(JSON.parse(stdout).targets['proto-image']).toBeUndefined();
        }
        const { stdout: projectList } = await nx([
          'show',
          'projects',
          '--json',
        ]);
        const otherProjects = (JSON.parse(projectList) as string[])
          .filter((name) => name !== 'fixture')
          .map((name) => '!' + name);
        for (const selector of ['tag:*', 'directory:*', 'name:*']) {
          await configureAdoptionDefaults({
            'proto-image': [
              {
                filter: { projects: [selector, ...otherProjects] },
                inputs: [],
              },
            ],
          });
          const before = await workspaceDigest(workspace);
          await expect(generate('adopt', '--project=fixture')).rejects.toThrow(
            /proto-image.*retain.*inputs/i,
          );
          expect(await workspaceDigest(workspace)).toBe(before);
          const { stdout } = await nx(['show', 'project', 'fixture', '--json']);
          expect(JSON.parse(stdout).targets['proto-image']).toBeUndefined();
        }
        await configureAdoptionDefaults({
          [packageName + ':bundle']: [
            {
              filter: { projects: ['fixture'] },
              continuous: true,
              cache: false,
            },
          ],
        });
        const beforeContinuousAdopt = await workspaceDigest(workspace);
        await expect(generate('adopt', '--project=fixture')).rejects.toThrow(
          /proto-image.*non-continuous/,
        );
        expect(await workspaceDigest(workspace)).toBe(beforeContinuousAdopt);

        await configureAdoptionDefaults({
          [packageName + ':bundle']: [additive],
          'proto-image': [unsafe],
        });
        await generate('adopt', '--project=fixture');
        const { stdout: adoptedGraph } = await nx([
          'show',
          'project',
          'fixture',
          '--json',
        ]);
        expect(
          JSON.parse(adoptedGraph).targets['proto-image'].inputs,
        ).toContain('{projectRoot}/project.json');
        await writeFile(nxJson, beforeAdoptionDefaults);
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

        const hiddenRoot = '.contracts/native';
        const hidden = join(workspace, hiddenRoot);
        await mkdir(join(hidden, 'acme/v1'), { recursive: true });
        await writeFile(join(hidden, 'buf.yaml'), 'version: v2\n');
        await writeFile(join(hidden, 'acme/v1/status.proto'), proto);
        await writeFile(
          join(hidden, 'project.json'),
          JSON.stringify({ name: 'hidden-contract', tags: ['.internal'] }),
        );
        const indexBeforeHidden = (await git('ls-files', '-s')).stdout;
        const listProjects = async () => {
          const { stdout } = await nx(['show', 'projects', '--json']);
          return (JSON.parse(stdout) as string[]).sort();
        };
        const projectsBeforeHidden = await listProjects();
        expect(projectsBeforeHidden).toContain('hidden-contract');
        const adoptHidden = () =>
          generate('adopt', '--project=hidden-contract');
        const generateHidden = () =>
          generate(
            'codegen',
            '--contract=status-api',
            '--name=hidden-codegen',
            '--directory=.contracts/generated',
            '--preset=go-grpc',
          );
        try {
          for (const selector of ['directory:**/native', 'tag:*internal']) {
            await configureAdoptionDefaults({
              'proto-image': [{ filter: { projects: [selector] }, inputs: [] }],
            });
            const before = await workspaceDigest(workspace);
            await expect(adoptHidden()).rejects.toThrow(
              /hidden-contract:proto-image.*retain.*inputs/i,
            );
            expect(await workspaceDigest(workspace)).toBe(before);
            expect(await listProjects()).toEqual(projectsBeforeHidden);
            expect((await git('ls-files', '-s')).stdout).toBe(
              indexBeforeHidden,
            );
          }

          const generatedFilter = { projects: ['directory:**/generated'] };
          await configureAdoptionDefaults({
            codegen: [{ filter: generatedFilter, inputs: [] }],
          });
          const before = await workspaceDigest(workspace);
          await expect(generateHidden()).rejects.toThrow(
            /hidden-codegen:codegen.*retain.*inputs/i,
          );
          expect(await workspaceDigest(workspace)).toBe(before);
          expect(await listProjects()).toEqual(projectsBeforeHidden);
          expect((await git('ls-files', '-s')).stdout).toBe(indexBeforeHidden);

          const additionalInput = '{workspaceRoot}/nx.json';
          await configureAdoptionDefaults({
            'proto-image': [
              {
                filter: { projects: ['directory:**/native', 'tag:*internal'] },
                inputs: ['...', additionalInput],
              },
            ],
            codegen: [
              { filter: generatedFilter, inputs: ['...', additionalInput] },
            ],
          });
          await adoptHidden();
          await generateHidden();
          for (const [name, target] of [
            ['hidden-contract', 'proto-image'],
            ['hidden-codegen', 'codegen'],
          ]) {
            const { stdout } = await nx(['show', 'project', name, '--json']);
            expect(JSON.parse(stdout).targets[target].inputs).toContain(
              additionalInput,
            );
            await nx(['run', name + ':' + target, '--output-style=static']);
          }
          await access(
            join(
              workspace,
              '.contracts/generated/generated/corp/status/v1/api.pb.go',
            ),
          );
          expect((await git('ls-files', '-s')).stdout).toBe(indexBeforeHidden);
        } finally {
          await writeFile(nxJson, beforeAdoptionDefaults);
        }

        for (const directory of [
          '.nx/protobuf-reserved-project',
          'node_modules/protobuf-reserved-project',
        ]) {
          const before = await workspaceDigest(workspace);
          await expect(
            generate(
              'codegen',
              '--contract=status-api',
              '--name=reserved-codegen',
              '--directory=' + directory,
              '--preset=go-grpc',
            ),
          ).rejects.toThrow(/outside reserved directories/);
          await expect(
            access(join(workspace, directory)),
          ).rejects.toHaveProperty('code', 'ENOENT');
          expect(await workspaceDigest(workspace)).toBe(before);
        }

        const pathGuardConfig = JSON.parse(beforeAdoptionDefaults);
        pathGuardConfig.plugins.find(
          (plugin: { plugin: string }) => plugin.plugin === packageName,
        ).options.bundleDirectory = 'image ownership';
        const inferencePlugin = './protobuf-path-peer.cjs';
        pathGuardConfig.plugins.push(inferencePlugin);
        await writeFile(
          join(workspace, inferencePlugin),
          `
exports.createNodesV2 = ['**/protobuf-peer.fixture', (files, _options, context) => files.map((file) => {
  const root = file.slice(0, file.lastIndexOf('/'));
  if (root === 'governance-owner') {
    return [file, { projects: { [root]: { name: 'protobuf-governance', root } } }];
  }
  return [file, { projects: { [root]: {
    name: 'inferred-owner',
    projectType: 'application',
    tags: ['peer:inferred'],
    root,
    targets: {
      ...(require('node:fs').readFileSync(require('node:path').join(context.workspaceRoot, file), 'utf8') === 'override-inputs' ? { 'proto-image': { inputs: [] } } : {}),
      ...(require('node:fs').readFileSync(require('node:path').join(context.workspaceRoot, file), 'utf8') === 'existing-task' ? { 'proto-lint': { executor: 'nx:run-commands', options: { command: 'echo existing' } } } : {}),
      models: {
        executor: '@hao-nx-toolkit/asyncapi:codegen',
        outputs: ['{workspaceRoot}/foreign model output'],
      },
      openapi: {
        executor: '@hao-nx-toolkit/openapi-go:codegen',
        outputs: [
          '{projectRoot}/api[[]v1[]]/**/*',
          '{workspaceRoot}/image ownership/inferred-guard/api[[]v1[]]/**/*',
        ],
      },
      archive: {
        executor: '@hao-nx-toolkit/asyncapi:bundle',
        outputs: ['{workspaceRoot}/image ownership/foreign-output/schema.binpb'],
      },
    },
  } } }];
})];
`,
        );
        await writeFile(nxJson, JSON.stringify(pathGuardConfig));
        try {
          const peerRoot = 'image ownership/path-guard';
          await mkdir(join(workspace, peerRoot), { recursive: true });
          await writeFile(
            join(workspace, peerRoot, 'project.json'),
            JSON.stringify({ name: 'output-owner' }),
          );
          const inferredRoot = join(
            workspace,
            'image ownership/inferred-guard',
          );
          await mkdir(inferredRoot, { recursive: true });
          await writeFile(join(inferredRoot, 'protobuf-peer.fixture'), '');
          const inferredPath = 'image ownership/inferred-guard';
          const identityBefore = await workspaceDigest(workspace);
          const indexBeforeIdentity = (await git('ls-files', '-s')).stdout;
          const showPeer = () =>
            nx(['show', 'project', 'inferred-owner', '--json']);
          const graphBeforeIdentity = JSON.parse((await showPeer()).stdout);
          for (const generator of ['contract', 'codegen']) {
            const extras =
              generator === 'codegen'
                ? ['--contract=status-api', '--preset=go-grpc']
                : [];
            for (const [name, root, diagnostic] of [
              [
                'inferred-owner',
                'distinct-project',
                /already exists at .*inferred-guard/,
              ],
              [
                'requested-name',
                inferredPath,
                /already contains project "inferred-owner"/,
              ],
              ['inferred-owner', inferredPath, /already exists/],
            ] as const) {
              await expect(
                generate(
                  generator,
                  '--name=' + name,
                  '--directory=' + root,
                  ...extras,
                ),
              ).rejects.toThrow(diagnostic);
            }
          }
          await expect(
            generate(
              'codegen',
              '--name=nested-peer',
              '--directory=' + inferredPath + '/nested-peer',
              '--contract=status-api',
              '--preset=go-grpc',
            ),
          ).rejects.toThrow(/Generated project .* overlaps .*inferred-guard/);
          expect(JSON.parse((await showPeer()).stdout)).toEqual(
            graphBeforeIdentity,
          );
          expect(await workspaceDigest(workspace)).toBe(identityBefore);
          expect((await git('ls-files', '-s')).stdout).toBe(
            indexBeforeIdentity,
          );

          const governanceRoot = join(workspace, 'governance-owner');
          await mkdir(governanceRoot);
          await writeFile(join(governanceRoot, 'protobuf-peer.fixture'), '');
          const governanceFile = join(
            workspace,
            'protobuf-governance/project.json',
          );
          const governanceSave = join(workspace, 'governance-backup.json');
          await rename(governanceFile, governanceSave);
          const beforeGovernance = await workspaceDigest(workspace);
          const governanceGraph = await listProjects();
          await expect(
            generate('init', '--governance', '--skipInstall', '--skipFormat'),
          ).rejects.toThrow(/name or directory is already in use/);
          expect(await workspaceDigest(workspace)).toBe(beforeGovernance);
          expect(await listProjects()).toEqual(governanceGraph);
          await rm(governanceRoot, { recursive: true });
          await rename(governanceSave, governanceFile);

          const orphan = join(workspace, 'orphan-generated');
          await mkdir(orphan);
          await writeFile(join(orphan, 'protobuf.codegen.json'), '{}');
          const beforeOrphan = await workspaceDigest(workspace);
          const orphanGraph = await listProjects();
          await expect(
            generate(
              'contract',
              '--name=orphan-generated',
              '--directory=orphan-generated',
            ),
          ).rejects.toThrow(/Declare a separate Protobuf generated project/);
          expect(await workspaceDigest(workspace)).toBe(beforeOrphan);
          expect(await listProjects()).toEqual(orphanGraph);
          await rm(orphan, { recursive: true });

          await mkdir(join(generatedRoot, 'proto'), { recursive: true });
          await writeFile(join(generatedRoot, 'buf.yaml'), config);
          await writeFile(join(generatedRoot, 'proto', 'types.proto'), proto);
          const beforeMixedRole = await workspaceDigest(workspace);
          const roleGraph = await listProjects();
          await expect(
            generate('adopt', '--project=status-go'),
          ).rejects.toThrow(/Declare a separate Protobuf generated project/);
          expect(await workspaceDigest(workspace)).toBe(beforeMixedRole);
          expect(await listProjects()).toEqual(roleGraph);
          await rm(join(generatedRoot, 'buf.yaml'));
          await rm(join(generatedRoot, 'proto'), { recursive: true });

          const adoptionSource = join(workspace, 'identity-adopt');
          for (const directory of [adoptionSource, inferredRoot]) {
            await mkdir(join(directory, 'proto'), { recursive: true });
            await writeFile(join(directory, 'buf.yaml'), config);
            await writeFile(join(directory, 'proto', 'types.proto'), proto);
          }
          const beforeIdentityAdoption = await workspaceDigest(workspace);
          await expect(
            generate(
              'adopt',
              '--name=inferred-owner',
              '--directory=identity-adopt',
            ),
          ).rejects.toThrow(/already exists at .*inferred-guard/);
          await expect(
            generate(
              'adopt',
              '--name=requested-name',
              '--directory=' + inferredPath,
            ),
          ).rejects.toThrow(/already contains project "inferred-owner"/);
          expect(await workspaceDigest(workspace)).toBe(beforeIdentityAdoption);
          expect(JSON.parse((await showPeer()).stdout)).toEqual(
            graphBeforeIdentity,
          );
          expect((await git('ls-files', '-s')).stdout).toBe(
            indexBeforeIdentity,
          );

          const unsafeConfig = {
            ...pathGuardConfig,
            targetDefaults: {
              ...pathGuardConfig.targetDefaults,
              [packageName + ':bundle']: [
                { filter: { projects: ['tag:peer:inferred'] }, inputs: [] },
              ],
            },
          };
          await writeFile(nxJson, JSON.stringify(unsafeConfig));
          const beforeUnsafeTags = await workspaceDigest(workspace);
          await expect(
            generate('adopt', '--project=inferred-owner'),
          ).rejects.toThrow(/retain the inferred Protobuf inputs/);
          expect(await workspaceDigest(workspace)).toBe(beforeUnsafeTags);
          expect(JSON.parse((await showPeer()).stdout)).toEqual(
            graphBeforeIdentity,
          );
          await writeFile(nxJson, JSON.stringify(pathGuardConfig));

          const prospectivePlugin = './prospective-peer.cjs';
          await writeFile(
            join(workspace, prospectivePlugin),
            `
exports.createNodesV2 = ['**/project.json', files => files
  .filter(file => file.startsWith('prospective-'))
  .map(file => {
    const root = file.slice(0, file.lastIndexOf('/'));
    return [file, { projects: { [root]: {
      targets: root === 'prospective-generated'
        ? { codegen: { inputs: [] } }
        : { 'proto-image': { inputs: [] } }
    } } }];
  })];
`,
          );
          const withProspectivePeer = {
            ...pathGuardConfig,
            plugins: [...pathGuardConfig.plugins, prospectivePlugin],
          };
          await writeFile(nxJson, JSON.stringify(withProspectivePeer));
          for (const [generator, args] of [
            ['contract', ['--name=prospective-contract']],
            ['adopt', ['--name=prospective-adopt']],
            [
              'codegen',
              [
                '--name=prospective-generated',
                '--contract=status-api',
                '--preset=go-grpc',
              ],
            ],
          ] as const) {
            const root = args[0].slice('--name='.length);
            if (generator === 'adopt') {
              await mkdir(join(workspace, root, 'proto'), { recursive: true });
              await writeFile(join(workspace, root, 'buf.yaml'), config);
              await writeFile(
                join(workspace, root, 'proto/types.proto'),
                proto,
              );
            }
            const beforeProspective = await workspaceDigest(workspace);
            const beforeGraph = await listProjects();
            await expect(
              generate(generator, ...args, '--directory=' + root),
            ).rejects.toThrow(/prospective Nx graph failed/);
            expect(await workspaceDigest(workspace)).toBe(beforeProspective);
            expect(await listProjects()).toEqual(beforeGraph);
          }
          await writeFile(
            nxJson,
            JSON.stringify({
              ...pathGuardConfig,
              plugins: [prospectivePlugin, ...pathGuardConfig.plugins],
            }),
          );
          await generate(
            'contract',
            '--name=prospective-contract',
            '--directory=prospective-contract',
          );
          expect(await listProjects()).toContain('prospective-contract');
          await rm(join(workspace, 'prospective-contract'), {
            recursive: true,
          });
          await rm(join(workspace, 'prospective-adopt'), { recursive: true });
          await rm(join(workspace, prospectivePlugin));
          await writeFile(nxJson, JSON.stringify(pathGuardConfig));

          const overrideMarker = join(inferredRoot, 'protobuf-peer.fixture');
          const peerProjectFile = join(inferredRoot, 'project.json');
          await writeFile(
            peerProjectFile,
            JSON.stringify({ name: 'inferred-owner' }),
          );
          await writeFile(overrideMarker, 'existing-task');
          const originalTask = JSON.parse((await showPeer()).stdout);
          expect(originalTask.targets['proto-lint']).toMatchObject({
            executor: 'nx:run-commands',
            options: { command: 'echo existing' },
          });
          const beforeTaskCollision = await workspaceDigest(workspace);
          await expect(
            generate('adopt', '--project=inferred-owner'),
          ).rejects.toThrow(/preserve the existing target/);
          expect(await workspaceDigest(workspace)).toBe(beforeTaskCollision);
          expect(JSON.parse((await showPeer()).stdout)).toEqual(originalTask);
          await rm(peerProjectFile);
          await writeFile(overrideMarker, 'override-inputs');
          const beforeUnsafeTargets = await workspaceDigest(workspace);
          await expect(
            generate('adopt', '--project=inferred-owner'),
          ).rejects.toThrow(/prospective Nx graph failed/);
          expect(await workspaceDigest(workspace)).toBe(beforeUnsafeTargets);
          expect(JSON.parse((await showPeer()).stdout)).toEqual(
            graphBeforeIdentity,
          );
          const safeOrder = {
            ...pathGuardConfig,
            plugins: [
              inferencePlugin,
              ...pathGuardConfig.plugins.filter(
                (plugin: string | { plugin: string }) =>
                  plugin !== inferencePlugin,
              ),
            ],
          };
          await writeFile(nxJson, JSON.stringify(safeOrder));
          await generate('adopt', '--project=inferred-owner');
          const adoptedPeer = JSON.parse((await showPeer()).stdout);
          expect(adoptedPeer).toMatchObject({
            root: inferredPath,
            projectType: 'application',
            tags: ['peer:inferred'],
            metadata: { protobuf: { config: 'buf.yaml' } },
            targets: graphBeforeIdentity.targets,
          });
          expect(await readFile(join(inferredRoot, 'buf.yaml'), 'utf8')).toBe(
            config,
          );
          expect(
            await readFile(join(inferredRoot, 'proto', 'types.proto'), 'utf8'),
          ).toBe(proto);
          await rm(join(inferredRoot, 'project.json'));
          await writeFile(overrideMarker, '');
          await writeFile(nxJson, JSON.stringify(pathGuardConfig));
          for (const directory of [adoptionSource, inferredRoot]) {
            await rm(join(directory, 'buf.yaml'));
            await rm(join(directory, 'proto'), { recursive: true });
          }

          const inferredPackage = join(inferredRoot, 'package.json');
          await writeFile(
            inferredPackage,
            JSON.stringify({ name: 'inferred-owner', nx: {} }),
          );
          await mkdir(join(inferredRoot, 'proto'), { recursive: true });
          await writeFile(join(inferredRoot, 'buf.yaml'), config);
          await writeFile(join(inferredRoot, 'proto/types.proto'), proto);
          await generate('adopt', '--project=inferred-owner');
          expect(JSON.parse((await showPeer()).stdout)).toMatchObject({
            root: inferredPath,
            projectType: 'application',
            metadata: { protobuf: { config: 'buf.yaml' } },
            targets: graphBeforeIdentity.targets,
          });
          const afterPackageAdopt = await workspaceDigest(workspace);
          await generate('adopt', '--project=inferred-owner');
          expect(await workspaceDigest(workspace)).toBe(afterPackageAdopt);
          await rm(inferredPackage);
          await rm(join(inferredRoot, 'buf.yaml'));
          await rm(join(inferredRoot, 'proto'), { recursive: true });

          // Nx keeps the inferred executor and outputs when only metadata is authored.
          const authoredPeer = {
            models: { metadata: { description: 'Events' } },
          };
          await writeFile(
            join(inferredRoot, 'project.json'),
            JSON.stringify({
              name: 'inferred-owner',
              targets: authoredPeer,
            }),
          );
          const peerPackage = join(inferredRoot, 'package.json');
          await writeFile(
            peerPackage,
            JSON.stringify({
              name: 'inferred-owner',
              private: true,
              nx: {
                targets: { openapi: { metadata: { description: 'Client' } } },
              },
            }),
          );
          const rootPackage = await readFile(manifest, 'utf8');
          await writeFile(
            manifest,
            JSON.stringify({
              ...JSON.parse(rootPackage),
              workspaces: ['image ownership/inferred-guard'],
            }),
          );
          const { targets: peerTargets } = JSON.parse(
            (await nx(['show', 'project', 'inferred-owner', '--json'])).stdout,
          );
          expect(peerTargets.models).toMatchObject({
            executor: '@hao-nx-toolkit/asyncapi:codegen',
            outputs: ['{workspaceRoot}/foreign model output'],
            metadata: { description: 'Events' },
          });
          expect(peerTargets.openapi).toMatchObject({
            executor: '@hao-nx-toolkit/openapi-go:codegen',
            outputs: [
              '{projectRoot}/api[[]v1[]]/**/*',
              '{workspaceRoot}/image ownership/inferred-guard/api[[]v1[]]/**/*',
            ],
            metadata: { description: 'Client' },
          });
          const pendingRoot = join(workspace, 'pending-adopt');
          await mkdir(pendingRoot);
          await writeFile(join(pendingRoot, 'buf.yaml'), config);
          const projectsBeforePaths = await listProjects();
          expect(projectsBeforePaths).toContain('output-owner');
          expect(projectsBeforePaths).toContain('inferred-owner');
          const rejectRoots = [
            'libs/generated/protobuf/status-go/generated',
            'foreign model output',
            'image ownership/inferred-guard/api[v1]',
          ];
          for (const output of rejectRoots) {
            const native = join(workspace, output, 'pending-adopt');
            await mkdir(native, { recursive: true });
            await writeFile(join(native, 'buf.yaml'), config);
          }
          const beforePaths = await workspaceDigest(workspace);
          for (const output of rejectRoots) {
            const child = output + '/new-contract';
            await expect(
              generate(
                'contract',
                '--name=new-contract',
                '--directory=' + child,
              ),
            ).rejects.toThrow(/project root .* overlaps output/);
            await expect(access(join(workspace, child))).rejects.toHaveProperty(
              'code',
              'ENOENT',
            );
            await expect(
              generate(
                'adopt',
                '--name=new-contract',
                '--directory=' + output + '/pending-adopt',
              ),
            ).rejects.toThrow(/project root .* overlaps output/);
          }
          env.NX_CACHE_PROJECT_GRAPH = 'false';
          try {
            await expect(
              generate(
                'contract',
                '--name=uncached-contract',
                '--directory=foreign model output/uncached-contract',
              ),
            ).rejects.toThrow(
              /project root .* overlaps output .*inferred-owner:models/,
            );
            await expect(
              generate(
                'codegen',
                '--contract=status-api',
                '--name=uncached-models',
                '--directory=foreign model output/uncached-models',
                '--preset=go-grpc',
              ),
            ).rejects.toThrow(
              /project root .* overlaps output .*inferred-owner:models/,
            );
          } finally {
            delete env.NX_CACHE_PROJECT_GRAPH;
          }
          await expect(
            generate('contract', '--name=node_modules', '--directory=regular'),
          ).rejects.toThrow(/outside reserved directories/);
          await expect(
            generate(
              'adopt',
              '--name=node_modules',
              '--directory=pending-adopt',
            ),
          ).rejects.toThrow(/outside reserved directories/);
          await expect(
            generate('contract', '--name=path-guard'),
          ).rejects.toThrow(/path-guard:proto-image.*overlaps project root/);
          await expect(
            generate('adopt', '--name=path-guard', '--directory=pending-adopt'),
          ).rejects.toThrow(/path-guard:proto-image.*overlaps project root/);
          await expect(
            generate(
              'codegen',
              '--contract=status-api',
              '--name=image-root',
              '--directory=image ownership/status-api',
              '--preset=go-grpc',
            ),
          ).rejects.toThrow(/status-api:proto-image.*overlaps project root/);
          await expect(
            generate('contract', '--name=inferred-guard'),
          ).rejects.toThrow(
            /inferred-guard:proto-image.*overlaps project root/,
          );
          await expect(
            generate('contract', '--name=foreign-output'),
          ).rejects.toThrow(
            /foreign-output:proto-image.*overlaps.*inferred-owner:archive/,
          );
          expect(await workspaceDigest(workspace)).toBe(beforePaths);
          expect(await listProjects()).toEqual(projectsBeforePaths);
          expect((await git('ls-files', '-s')).stdout).toBe(indexBeforeHidden);

          const siblingRoot = 'image ownership/inferred-guard/api-v1';
          await generate(
            'contract',
            '--name=legal-sibling',
            '--directory=' + siblingRoot,
          );
          const cleanProjects = await listProjects();
          expect(cleanProjects).toContain('legal-sibling');
          const authoredRoot = join(
            workspace,
            'image ownership/inferred-guard/api[v1]/authored-child',
          );
          await rename(join(workspace, siblingRoot), authoredRoot);
          try {
            await expect(listProjects()).rejects.toThrow(
              /Protobuf project root .*authored-child.* overlaps output .*api\[v1\]/s,
            );
          } finally {
            await rename(authoredRoot, join(workspace, siblingRoot));
          }
          expect(await listProjects()).toEqual(cleanProjects);
          await writeFile(manifest, rootPackage);
        } finally {
          await writeFile(nxJson, beforeAdoptionDefaults);
        }

        const nativePackage = join(workspace, 'native-package');
        await mkdir(join(nativePackage, 'acme/v1'), { recursive: true });
        await writeFile(join(nativePackage, 'buf.yaml'), 'version: v2\n');
        await writeFile(
          join(nativePackage, 'acme/v1/status.proto'),
          [
            'syntax = "proto3";',
            'package acme.v1;',
            'option go_package = "example.com/native/acme/v1;acmev1";',
            'message Status {}',
            '',
          ].join('\n'),
        );
        const packageFile = join(nativePackage, 'package.json');
        const packageConfig = {
          name: 'native-package',
          private: true,
          keywords: ['contract-fixture'],
          scripts: { 'proto-lint': 'echo retained' },
          nx: {
            tags: ['team:platform'],
            targets: {
              ...originalProject.targets,
              'proto-lint': { cache: true },
            },
          },
        };
        await writeFile(packageFile, JSON.stringify(packageConfig));
        await writeFile(
          manifest,
          JSON.stringify({
            ...JSON.parse(await readFile(manifest, 'utf8')),
            workspaces: ['native-package'],
          }),
        );
        const packageConflict = await workspaceDigest(workspace);
        await expect(
          generate(
            'adopt',
            '--name=native-package',
            '--directory=native-package',
          ),
        ).rejects.toThrow(/rename Protobuf target "proto-lint"/);
        expect(await workspaceDigest(workspace)).toBe(packageConflict);

        await writeFile(
          packageFile,
          JSON.stringify({
            ...packageConfig,
            nx: {
              ...packageConfig.nx,
              metadata: { protobuf: { config: 'buf.yaml' } },
            },
          }),
        );
        await expect(nx(['show', 'projects', '--json'])).rejects.toThrow(
          /rename Protobuf target "proto-lint"/,
        );
        await writeFile(packageFile, JSON.stringify(packageConfig));
        const renamedConfig = JSON.parse(await readFile(nxJson, 'utf8'));
        renamedConfig.plugins[0].options.lintTargetName = 'buf-lint';
        const setNativeBundleInputs = (selector: string, inputs: string[]) =>
          writeFile(
            nxJson,
            JSON.stringify({
              ...renamedConfig,
              targetDefaults: {
                ...renamedConfig.targetDefaults,
                [packageName + ':bundle']: [
                  { filter: { projects: [selector] }, inputs },
                ],
              },
            }),
          );
        const showNative = async () =>
          JSON.parse(
            (await nx(['show', 'project', 'native-package', '--json'])).stdout,
          );
        const adoptNative = () =>
          generate(
            'adopt',
            '--name=native-package',
            '--directory=native-package',
          );

        for (const [selector, isPrivate] of [
          ['tag:npm:private', true],
          ['tag:npm:public', false],
          ['tag:npm:contract-fixture', true],
          ['name:native.pack.ge', true],
        ] as const) {
          await writeFile(
            packageFile,
            JSON.stringify({ ...packageConfig, private: isPrivate }),
          );
          await setNativeBundleInputs(selector, ['{projectRoot}/buf.yaml']);
          const before = await workspaceDigest(workspace);
          const beforeGraph = await showNative();
          expect(beforeGraph.tags).toContain(
            isPrivate ? 'npm:private' : 'npm:public',
          );
          expect(beforeGraph.tags).toContain('npm:contract-fixture');
          await expect(adoptNative()).rejects.toThrow(
            /proto-image.*retain.*inputs/i,
          );
          expect(await workspaceDigest(workspace)).toBe(before);
          expect(await showNative()).toEqual(beforeGraph);
        }

        await setNativeBundleInputs('tag:npm:private', [
          '...',
          '{projectRoot}/package.json',
        ]);
        await adoptNative();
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
        const nativeProject = await showNative();
        expect(nativeProject.metadata.js).toMatchObject({
          packageName: 'native-package',
          isInPackageManagerWorkspaces: true,
        });
        const nativeTargets = nativeProject.targets;
        expect(nativeTargets['proto-image'].inputs).toContain(
          '{projectRoot}/package.json',
        );
        expect(nativeTargets['buf-lint'].executor).toBe(
          '@hao-nx-toolkit/protobuf:lint',
        );
        expect(nativeTargets['proto-lint']).toMatchObject({
          executor: 'nx:run-script',
          cache: true,
        });
        const nativeBundle = 'dist/proto images/native-package/schema.binpb';
        const nativeDescriptor = resolveProtobufContract(
          {
            nodes: { 'native-package': { data: nativeProject } },
            dependencies: {},
          },
          'native-package',
        );
        expect(nativeDescriptor).toEqual({
          name: 'native-package',
          protocol: 'protobuf',
          root: 'native-package',
          module: 'native-package',
          bundle: { target: 'proto-image', output: nativeBundle },
        });
        await nx([
          'run',
          'native-package:proto-image',
          '--output-style=static',
        ]);
        expect(
          (await readFile(join(workspace, nativeBundle))).byteLength,
        ).toBeGreaterThan(0);
        await generate(
          'codegen',
          '--contract=native-package',
          '--name=native-go',
          '--preset=go-grpc',
          '--generatedMode=ephemeral',
        );
        await nx(['run', 'native-go:codegen', '--output-style=static']);
        expect(
          await readFile(
            join(
              workspace,
              'libs/generated/protobuf/native-go/generated/acme/v1/status.pb.go',
            ),
            'utf8',
          ),
        ).toMatch(/type Status struct/);
        await git(
          'add',
          '-f',
          '--',
          'nx.json',
          'package.json',
          '.nxignore',
          'fixture',
          'native-package',
        );
        await git(
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.test',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-qm',
          'Track adopted contracts',
        );
        const { stdout: adoptedBaseline } = await git('rev-parse', 'HEAD');
        await nx([
          'run',
          'protobuf-governance:check-deletions',
          '--output-style=static',
          '--against=' + adoptedBaseline,
        ]);
        const nativeManifest = JSON.parse(await readFile(packageFile, 'utf8'));
        nativeManifest.nx.metadata.protobuf.breaking = {
          against: adoptedBaseline,
        };
        await writeFile(packageFile, JSON.stringify(nativeManifest));
        const nativeBreaking = await nx([
          'run',
          'native-package:breaking',
          '--output-style=static',
        ]);
        expect(nativeBreaking.stdout).toContain(
          'protobuf:native-package: pass against ' + adoptedBaseline,
        );
        const script = await nx([
          'run',
          'native-package:proto-lint',
          '--output-style=static',
        ]);
        expect(script.stdout).toMatch(/^retained$/m);
      }
      const { stdout } = await nx(['show', 'projects', '--json']);
      expect(JSON.parse(stdout)).toContain('fixture');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  },
  360_000,
);

it('applies baseline-policy through the installed Nx CLI', async () => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'protobuf-policy-')));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith('NX_') && name !== 'NODE_PATH',
    ),
  );
  Object.assign(env, {
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    NX_NO_CLOUD: 'true',
    NX_SKIP_LOG_GROUPING: 'true',
    FORCE_COLOR: '0',
  });
  const run = (program: string, args: string[], directory = cwd) =>
    execa(program, args, {
      cwd: directory,
      env,
      extendEnv: false,
      timeout: 120_000,
    });
  try {
    await run(
      'pnpm',
      ['pack', '--out', join(cwd, 'protobuf.tgz')],
      join(repository, 'packages/protobuf'),
    );
    const manifest = join(cwd, 'package.json');
    await writeFile(
      manifest,
      JSON.stringify({
        name: 'protobuf-policy-fixture',
        private: true,
        devDependencies: {
          nx: nxVersion,
          [packageName]: 'file:./protobuf.tgz',
          '@bufbuild/buf': '1.76.0',
        },
      }),
    );
    await run('npm', [
      'install',
      '--prefer-offline',
      '--no-audit',
      '--no-fund',
    ]);
    const local = createRequire(manifest);
    await writeFile(
      join(cwd, 'nx.json'),
      JSON.stringify({
        neverConnectToCloud: true,
        plugins: [{ plugin: packageName }],
      }),
    );
    const contract = join(cwd, 'contracts/status');
    await mkdir(join(contract, 'proto/status/v1'), { recursive: true });
    await writeFile(
      join(contract, 'buf.yaml'),
      'version: v2\nmodules:\n  - path: proto\n',
    );
    const declaration = join(contract, 'project.json');
    const declarePolicy = (mode: 'enforce' | 'warn') =>
      writeFile(
        declaration,
        JSON.stringify({
          name: 'status-api',
          metadata: {
            protobuf: { config: 'buf.yaml', breaking: { policy: { mode } } },
          },
        }),
      );
    const source = 'contracts/status/proto/status/v1/status.proto';
    const schema =
      'syntax = "proto3";\npackage status.v1;\nmessage Status { string code = 1; }\n';
    const git = (...args: string[]) => run('git', args);
    const commit = async (message: string) => {
      await git('add', '--', 'nx.json', 'contracts');
      await git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        message,
      );
      return (await git('rev-parse', 'HEAD')).stdout;
    };
    await git('init', '-q');
    await writeFile(join(cwd, source), schema);
    await declarePolicy('warn');
    const warningBaseline = await commit('Commit the warning policy');
    await declarePolicy('enforce');
    await writeFile(
      join(cwd, source),
      schema.replace('string code', 'int32 code'),
    );

    const compare = (against: string, ...args: string[]) =>
      execa(
        process.execPath,
        [
          local.resolve('nx/bin/nx.js'),
          'affected',
          '-t',
          'breaking',
          '--files=' + source,
          '--against=' + against,
          '--output-style=static',
          ...args,
        ],
        { cwd, env, extendEnv: false, timeout: 120_000, reject: false },
      );
    const result = await compare(
      warningBaseline,
      '--policy.source=baseline',
      '--format=json',
      '--reportFile=report.json',
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    const saved = (await readFile(join(cwd, 'report.json'), 'utf8')).trim();
    expect(result.stdout).toContain(saved);
    expect(JSON.parse(saved)).toMatchObject({
      project: 'status-api',
      baseline: warningBaseline,
      policy: { source: 'baseline', mode: 'warn' },
      policyOrigin: {
        revision: warningBaseline,
        project: 'status-api',
        fields: { mode: 'project' },
      },
      status: 'breaking',
      findings: [
        expect.objectContaining({ ruleId: 'FIELD_SAME_TYPE', action: 'warn' }),
      ],
      decision: 'warn',
      success: true,
    });
    const text = await compare(warningBaseline, '--policy.source=baseline');
    expect(text.exitCode, text.stdout + text.stderr).toBe(0);
    expect(text.stdout).toContain(
      `protobuf:status-api: breaking against ${warningBaseline} (decision: warn, policy: warn)`,
    );
    expect(text.stdout).toContain(
      `Policy source: baseline (revision: ${warningBaseline}, project: status-api, mode: project).`,
    );
    const current = await compare(warningBaseline, '--policy.source=current');
    expect(current.exitCode, current.stdout + current.stderr).toBe(1);
    expect(current.stdout).toContain('(decision: fail, policy: enforce)');
    expect(current.stdout).toContain('Policy source: current.');

    const override = await compare(
      warningBaseline,
      '--policy.source=baseline',
      '--policy.mode=warn',
    );
    expect(override.exitCode, override.stdout + override.stderr).toBe(1);
    expect(override.stdout).toContain('policy.mode cannot be overridden');

    await writeFile(join(cwd, source), schema);
    const enforcedBaseline = await commit('Release with policy enforce');
    await declarePolicy('warn');
    await writeFile(
      join(cwd, source),
      schema.replace('string code', 'int32 code'),
    );

    const omitted = await compare(enforcedBaseline);
    expect(omitted.exitCode, omitted.stdout + omitted.stderr).toBe(0);
    expect(omitted.stdout).toContain('(decision: warn, policy: warn)');
    expect(omitted.stdout).toContain('Policy source: current.');

    const enforced = await compare(
      enforcedBaseline,
      '--policy.source=baseline',
    );
    expect(enforced.exitCode, enforced.stdout + enforced.stderr).toBe(1);
    expect(enforced.stdout).toContain('(decision: fail, policy: enforce)');
    expect(enforced.stdout).toContain(
      `Policy source: baseline (revision: ${enforcedBaseline}, project: status-api, mode: project).`,
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 180_000);
