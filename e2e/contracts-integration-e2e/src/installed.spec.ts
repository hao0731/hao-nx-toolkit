import { execa } from 'execa';
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  symlink,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, sep } from 'node:path';

const scope = '@hao-nx-toolkit/';
const plugins = ['asyncapi', 'protobuf', 'openapi'];
const nxVersion = process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0';
const repository = join(import.meta.dirname, '../../..');

function toolkitPackagePaths(paths: string[]): string[] {
  return paths.filter((path) => {
    const [, ...packageNames] = ('/' + path).split('/node_modules/');
    return packageNames.at(-1)?.startsWith(scope);
  });
}

it('counts toolkit packages at each install depth', () => {
  expect(
    toolkitPackagePaths([
      '',
      'node_modules/@hao-nx-toolkit/openapi',
      'node_modules/@hao-nx-toolkit/openapi/node_modules/minimatch',
      'node_modules/other/node_modules/@hao-nx-toolkit/protobuf',
    ]),
  ).toEqual([
    'node_modules/@hao-nx-toolkit/openapi',
    'node_modules/other/node_modules/@hao-nx-toolkit/protobuf',
  ]);
});

// On Windows, the sequential installs, Nx invocations and workspace cleanup
// can exceed four minutes even when every command finishes within its limit.
it('keeps installed OpenAPI, AsyncAPI and Protobuf contracts independent in one workspace', async () => {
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
  const run = (
    program: string,
    args: string[],
    cwd = workspace,
    reject = true,
  ) =>
    execa(program, args, {
      cwd,
      env,
      extendEnv: false,
      timeout: 120_000,
      reject,
    });
  let testError: unknown;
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
    const installedToolkitPackages = toolkitPackagePaths(
      Object.keys(lock.packages),
    );
    expect(installedToolkitPackages.sort()).toEqual(
      plugins.map((name) => 'node_modules/' + scope + name).sort(),
    );

    const nx = (args: string[], reject = true) =>
      run(
        process.execPath,
        [local.resolve('nx/bin/nx.js'), ...args],
        workspace,
        reject,
      );
    for (const plugin of plugins) {
      const name = scope + plugin;
      expect(local.resolve(name)).toContain(sep + 'node_modules' + sep);
      expect(local(name).createNodesV2).toEqual([
        expect.any(String),
        expect.any(Function),
      ]);
      const symbol =
        plugin === 'openapi' ? 'resolveOpenApiContract' : plugin + 'Plugin';
      expect(typeof local(name + '/devkit')[symbol]).toBe(
        plugin === 'openapi' ? 'function' : 'string',
      );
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
    for (const [protocol, name] of [
      ['asyncapi', 'events'],
      ['protobuf', 'inventory'],
      ['openapi', 'catalog'],
    ]) {
      await nx([
        'generate',
        scope + protocol + ':contract',
        '--name=' + name,
        '--no-interactive',
        ...(protocol === 'protobuf'
          ? [
              '--goPackage=example.com/shop/inventory',
              '--javaPackage=com.example.inventory',
            ]
          : []),
      ]);
    }
    const nxConfig = JSON.parse(await readFile(nxJson, 'utf8'));
    const renamed = plugins.map((protocol) => ({
      plugin: scope + protocol,
      options: {
        bundleTargetName: protocol + '-bundle',
        ...(protocol === 'asyncapi'
          ? { bundleDirectory: 'build output/asyncapi' }
          : {}),
      },
    }));
    for (const configured of [renamed, [...renamed].reverse()]) {
      await writeFile(
        nxJson,
        JSON.stringify({ ...nxConfig, plugins: configured }),
      );
      for (const [name, protocol] of [
        ['events', 'asyncapi'],
        ['inventory', 'protobuf'],
        ['catalog', 'openapi'],
      ]) {
        const info = JSON.parse(
          (await nx(['show', 'project', name, '--json'])).stdout,
        );
        expect(info.tags ?? []).toEqual([]);
        expect(info.targets[protocol + '-bundle'].executor).toBe(
          scope + protocol + ':bundle',
        );
        expect(info.targets.bundle).toBeUndefined();
      }
    }

    if (process.env.TOOLKIT_E2E_CONTRACTS_SMOKE === '1') {
      await verifyInstalledGeneration(workspace, nx);
      return;
    }

    await verifyAffected(workspace, nx, run, env);

    const legacySpec = join(
      workspace,
      'contracts/openapi/catalog/openapi.yaml',
    );
    const legacyBytes = await readFile(legacySpec);
    await expect(
      nx([
        'run',
        'events:asyncapi-bundle',
        '--output=contracts/openapi/catalog/openapi.yaml',
        '--output-style=static',
      ]),
    ).rejects.toThrow(/Set bundleDirectory/);
    expect(await readFile(legacySpec)).toEqual(legacyBytes);

    const baseline = await verifyHistory(workspace, nx, run);
    await verifyMixedCompatibility(workspace, nx, baseline);

    // Collision detection must work before either output has been written.
    await rm(
      join(workspace, 'dist/contracts/protobuf/inventory/schema.binpb'),
      {
        force: true,
      },
    );
    const colliding = renamed.map((entry) =>
      entry.plugin === scope + 'asyncapi'
        ? {
            ...entry,
            options: {
              ...entry.options,
              bundleDirectory: 'dist/contracts/protobuf/inventory/schema.binpb',
            },
          }
        : entry,
    );
    await writeFile(
      nxJson,
      JSON.stringify({ ...nxConfig, plugins: colliding }),
    );
    await expect(nx(['show', 'projects', '--json'])).rejects.toThrow(
      /overlaps.*inventory/,
    );
    const collision = (protocol: string, bundleDirectory: string) =>
      renamed.map((entry) =>
        entry.plugin === scope + protocol
          ? { ...entry, options: { ...entry.options, bundleDirectory } }
          : entry,
      );
    await symlink(
      join(workspace, 'fixture'),
      join(workspace, 'linked-output'),
      'junction',
    );
    for (const [directory, diagnostic] of [
      ['linked-output', /symbolic link/],
      ['.nx/output', /reserved/],
      ['../outside', /relative path/],
      ['build(output)', /parentheses/],
      ['contracts/openapi/catalog', /overlaps.*catalog/],
    ] as const) {
      await writeFile(
        nxJson,
        JSON.stringify({
          ...nxConfig,
          plugins: collision('asyncapi', directory),
        }),
      );
      await expect(nx(['show', 'projects', '--json'])).rejects.toThrow(
        diagnostic,
      );
    }
    await writeFile(
      nxJson,
      JSON.stringify({
        ...nxConfig,
        plugins: collision(
          'openapi',
          'dist/contracts/protobuf/inventory/schema.binpb',
        ),
      }),
    );
    await expect(nx(['show', 'projects', '--json'])).rejects.toThrow(
      /overlaps.*inventory/,
    );
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    // Windows can briefly retain handles after the nested Nx processes exit.
    await rm(workspace, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 200,
    }).catch((cleanupError) => {
      if (testError === undefined) throw cleanupError;
      throw new AggregateError(
        [testError, cleanupError],
        'Both the installed contract test and workspace cleanup failed',
      );
    });
  }
}, 360_000);

it.runIf(
  process.env.TOOLKIT_E2E_JAVA_GRPC === '1' &&
    process.env.TOOLKIT_E2E_MODEL_INTEROP === '1',
)(
  'runs generated inventory, checkout and fulfillment in an installed workspace',
  async () => {
    const artifacts = await realpath(
      await mkdtemp(join(tmpdir(), 'toolkit-checkout-artifacts-')),
    );
    try {
      const archives = [];
      for (const plugin of ['asyncapi', 'protobuf']) {
        const archive = join(artifacts, plugin + '.tgz');
        await execa('pnpm', ['pack', '--out', archive], {
          cwd: join(repository, 'packages', plugin),
        });
        archives.push(archive);
      }

      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !name.startsWith('NX_') && name !== 'NODE_PATH',
        ),
      );
      const { stdout } = await execa(
        'bash',
        [join(repository, 'examples/ecommerce-checkout/run.sh'), ...archives],
        {
          env: { ...env, TOOLKIT_E2E_NX_VERSION: nxVersion },
          extendEnv: false,
          timeout: 300_000,
        },
      );
      const checkout = stdout.split('\n').flatMap((line) => {
        const result = line.split('checkout evidence ')[1];
        return result ? [result.trim()] : [];
      });
      expect(checkout).toEqual([
        'EC01 OK stock=5→3 reservations=1 orders=1 events=1 shipments=1',
        'EC01-other-id OK stock=5→3 reservations=1 orders=1 events=1 shipments=1',
        'EC02 FAILED_PRECONDITION stock=5→5 reservations=0 orders=0 events=0 shipments=0',
        'EC03 INVALID_ARGUMENT stock=5→5 reservations=0 orders=0 events=0 shipments=0',
        'EC03-negative INVALID_ARGUMENT stock=5→5 reservations=0 orders=0 events=0 shipments=0',
      ]);
      const evidence = stdout
        .split('\n')
        .filter((line) => /(?:checkout|inventory) evidence /.test(line));
      expect(evidence).toHaveLength(15);
      console.info(evidence.join('\n'));
    } finally {
      await rm(artifacts, { recursive: true, force: true });
    }
  },
  360_000,
);

type Run = (
  program: string,
  args: string[],
  cwd?: string,
) => PromiseLike<{ stdout: string }>;
type Nx = (
  args: string[],
  reject?: boolean,
) => PromiseLike<{ stdout: string; stderr: string; exitCode?: number }>;

async function verifyInstalledGeneration(workspace: string, nx: Nx) {
  for (const args of [
    ['@hao-nx-toolkit/asyncapi:init', '--models'],
    [
      '@hao-nx-toolkit/asyncapi:models',
      '--contract=events',
      '--name=events-go',
      '--language=go',
      '--package=events',
      '--outputDirectory=generated models',
    ],
    [
      '@hao-nx-toolkit/protobuf:codegen',
      '--contract=inventory',
      '--name=inventory-go',
      '--preset=go-grpc',
      '--outputDirectory=generated stubs',
    ],
  ]) {
    await nx(['generate', ...args, '--no-interactive']);
  }
  const generate = () =>
    nx([
      'run-many',
      '-t',
      'codegen',
      '-p',
      'events-go,inventory-go',
      '--output-style=static',
    ]);
  await generate();
  const model = join(
    workspace,
    'libs/generated/asyncapi/events-go/generated models/StatusChanged.go',
  );
  const stubs = join(
    workspace,
    'libs/generated/protobuf/inventory-go/generated stubs',
  );
  expect(await readFile(model, 'utf8')).toContain('type StatusChanged struct');
  const paths = await readdir(stubs, { recursive: true });
  const client = paths.find((path) => path.endsWith('api_grpc.pb.go'));
  if (!client) throw new Error('Missing generated gRPC client');
  expect(await readFile(join(stubs, client), 'utf8')).toContain(
    'type StatusServiceClient interface',
  );
  const { stdout } = await nx(['show', 'projects', '--json']);
  expect(JSON.parse(stdout)).toEqual(
    expect.arrayContaining(['events-go', 'inventory-go']),
  );
  await generate();
  console.info(
    'Installed contract generation verified with npm and Nx ' + nxVersion,
  );
}

async function verifyAffected(
  workspace: string,
  nx: Nx,
  run: Run,
  env: NodeJS.ProcessEnv,
) {
  const generate = (protocol: string, generator: string, options: string[]) =>
    nx([
      'generate',
      '@hao-nx-toolkit/' + protocol + ':' + generator,
      '--no-interactive',
      ...options,
    ]);
  for (const language of ['go', 'java']) {
    const go = language === 'go';
    await generate('asyncapi', 'models', [
      '--contract=events',
      '--name=events-' + language,
      ...(go ? ['--tags=team:shop,role:sdk'] : []),
      '--language=' + language,
      '--package=' + (go ? 'events' : 'com.example.events'),
    ]);
    await generate('protobuf', 'codegen', [
      '--contract=inventory',
      '--name=inventory-' + language,
      ...(go ? ['--tags=team:shop,role:sdk'] : []),
      '--preset=' + language + '-grpc',
    ]);
  }
  const template = 'tools/go-ports';
  await cp(
    join(repository, 'examples/asyncapi-only/templates/go-ports'),
    join(workspace, template),
    { recursive: true },
  );
  await generate('asyncapi', 'template', [
    '--contract=events',
    '--name=events-ports',
    '--template=' + template,
    '--modelProject=events-go',
    '--parameters=' +
      JSON.stringify({
        package: 'ports',
        role: 'publisher',
        modelImport: 'example.com/shop/events',
      }),
  ]);

  for (const [protocol, name] of [
    ['asyncapi', 'events-go'],
    ['asyncapi', 'events-java'],
    ['asyncapi', 'events-ports'],
    ['protobuf', 'inventory-go'],
    ['protobuf', 'inventory-java'],
  ]) {
    const file = join(
      workspace,
      'libs/generated',
      protocol,
      name,
      'project.json',
    );
    const project = JSON.parse(await readFile(file, 'utf8'));
    if (name.endsWith('-go'))
      expect(project.tags).toEqual(['team:shop', 'role:sdk']);
    else expect(project).not.toHaveProperty('tags');
  }

  const consumers = {
    order: ['events-go', 'events-ports', 'inventory-go'],
    fulfillment: ['events-java'],
    stock: ['inventory-go'],
    'stock-client': ['inventory-java'],
  };
  for (const [consumer, generated] of Object.entries(consumers)) {
    const root = join(workspace, 'services', consumer);
    await mkdir(root, { recursive: true });
    await writeFile(
      join(root, 'project.json'),
      JSON.stringify({
        name: consumer,
        targets: { build: { command: 'node --version' } },
      }),
    );
    for (const project of generated) {
      await generate(
        project.startsWith('events-') ? 'asyncapi' : 'protobuf',
        'connect',
        ['--consumer=' + consumer, '--generated=' + project, '--targets=build'],
      );
    }
  }
  await mkdir(join(workspace, 'checkout'));
  await writeFile(
    join(workspace, 'checkout/project.json'),
    JSON.stringify({
      name: 'checkout',
      implicitDependencies: Object.keys(consumers),
    }),
  );

  const full = process.env.TOOLKIT_E2E_JAVA_GRPC === '1';
  const generateAll = () =>
    nx(['run-many', '-t', 'codegen', '--output-style=static']);
  await generate('asyncapi', 'init', ['--models']);
  if (full) {
    const bin = join(workspace, 'go-tools');
    for (const tool of [
      'google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11',
      'google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.1',
    ]) {
      env.GOBIN = bin;
      await run('go', ['install', tool]);
    }
    env.PATH = bin + delimiter + env.PATH;
    await generateAll();
    const second = await generateAll();
    expect(second.stdout).toMatch(/inventory-go:codegen +\[local cache\]/);
    expect(second.stdout).toMatch(/events-java:codegen +\[local cache\]/);
  }

  const scenarios = [
    {
      file: 'contracts/asyncapi/events/asyncapi.yaml',
      change: (source: string) =>
        source.replace('type: string', 'type: integer'),
      affected: [
        'events',
        'events-go',
        'events-java',
        'events-ports',
        'order',
        'fulfillment',
        'checkout',
      ],
      generated: ['events-go', 'events-java', 'events-ports'],
    },
    {
      file: 'contracts/protobuf/inventory/proto/api/v1/api.proto',
      change: (source: string) =>
        source.replace('string status', 'int32 status'),
      affected: [
        'inventory',
        'inventory-go',
        'inventory-java',
        'order',
        'stock',
        'stock-client',
        'checkout',
      ],
      generated: ['inventory-go', 'inventory-java'],
    },
    {
      file: 'libs/generated/protobuf/inventory-java/buf.gen.yaml',
      change: (source: string) => source + '\n# Java-only template edit\n',
      affected: ['inventory-java', 'stock-client', 'checkout'],
      generated: ['inventory-java'],
    },
  ];
  for (const { file, change, affected, generated } of scenarios) {
    const path = join(workspace, file);
    const original = await readFile(path, 'utf8');
    const modified = change(original);
    expect(modified).not.toBe(original);
    await writeFile(path, modified);
    const result = await nx([
      'show',
      'projects',
      '--affected',
      '--files=' + file,
      '--json',
    ]);
    expect(JSON.parse(result.stdout).sort()).toEqual(affected.sort());
    if (full) {
      const executed = (await generateAll()).stdout;
      for (const name of [
        'events-go',
        'events-java',
        'events-ports',
        'inventory-go',
        'inventory-java',
      ]) {
        const line = executed
          .split('\n')
          .find((entry) => entry.startsWith('> nx run ' + name + ':codegen'));
        expect(line).toBeDefined();
        if (generated.includes(name)) expect(line).not.toMatch(/local cache/);
        else expect(line).toMatch(/local cache/);
      }
    }
    await writeFile(path, original);
    if (full) await generateAll();
  }

  if (full) {
    const taskFile = join(workspace, 'order-task-graph.json');
    await nx(['run', 'order:build', '--graph=' + taskFile]);
    const graph = JSON.parse(await readFile(taskFile, 'utf8'));
    const taskGraph = graph.tasks ?? graph.taskGraph;
    const prerequisites = (target: string) =>
      taskGraph.dependencies[target]
        .map((item: string | { id: string }) =>
          typeof item === 'string' ? item : item.id,
        )
        .sort();
    expect(prerequisites('order:build')).toEqual([
      'events-go:codegen',
      'events-ports:codegen',
      'inventory-go:codegen',
    ]);
    expect(prerequisites('inventory-go:codegen')).toEqual([
      'inventory:protobuf-bundle',
    ]);
    expect(prerequisites('events-ports:codegen')).toEqual([
      'events:asyncapi-bundle',
    ]);
  }
  if (full) {
    const output = join(
      workspace,
      'libs/generated/asyncapi/events-go/generated',
    );
    const handwritten = join(output, 'manual.go');
    await writeFile(handwritten, 'package events\n// Handwritten fixture\n');
    await expect(nx(['run', 'events-go:codegen'])).rejects.toThrow(
      /unmanaged/i,
    );
    expect(await readFile(handwritten, 'utf8')).toContain(
      'Handwritten fixture',
    );
    await rm(handwritten);
  }
}

async function verifyHistory(workspace: string, nx: Nx, run: Run) {
  const git = (args: string[]) => run('git', args);
  await git(['init', '-q']);
  const root = 'contracts/asyncapi/events';
  await git([
    'add',
    'nx.json',
    root,
    'contracts/protobuf/inventory',
    'contracts/openapi/catalog',
  ]);
  await git([
    '-c',
    'user.name=Contract Fixture',
    '-c',
    'user.email=fixture@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Original contracts',
  ]);
  const baseline = (await git(['rev-parse', 'HEAD'])).stdout;
  const index = (await git(['ls-files', '--stage'])).stdout;
  await rename(
    join(workspace, root, 'asyncapi.yaml'),
    join(workspace, root, 'renamed.yaml'),
  );
  const projectFile = join(workspace, root, 'project.json');
  const project = JSON.parse(await readFile(projectFile, 'utf8'));
  project.metadata.asyncapi.entry = 'renamed.yaml';
  await writeFile(projectFile, JSON.stringify(project));
  const result = await nx([
    'run',
    'events:breaking',
    '--against=' + baseline,
    '--output-style=static',
  ]);
  expect(result.stdout).toContain('AsyncAPI events: pass');
  expect((await git(['rev-parse', 'HEAD'])).stdout).toBe(baseline);
  expect((await git(['ls-files', '--stage'])).stdout).toBe(index);
  return baseline;
}

async function verifyMixedCompatibility(
  workspace: string,
  nx: Nx,
  sha: string,
) {
  const projectFile = join(workspace, 'contracts/asyncapi/events/project.json');
  const project = JSON.parse(await readFile(projectFile, 'utf8'));
  project.metadata.asyncapi.breaking = { policy: { mode: 'warn' } };
  await writeFile(projectFile, JSON.stringify(project));

  for (const [file, before, after] of [
    [
      'asyncapi/events/renamed.yaml',
      'address: status.changed',
      'address: status.updated',
    ],
    ['openapi/catalog/openapi.yaml', /^paths:[\s\S]*$/m, 'paths: {}\n'],
    [
      'protobuf/inventory/proto/api/v1/api.proto',
      'string status = 1;',
      'int32 status = 1;',
    ],
  ] as const) {
    const path = join(workspace, 'contracts', file);
    const original = await readFile(path, 'utf8');
    const changed = original.replace(before, after);
    expect(changed, file).not.toBe(original);
    await writeFile(path, changed);
  }

  const compare = async (options: string[]) => {
    const result = await nx(
      [
        'affected',
        '-t',
        'breaking',
        '--base=' + sha,
        '--against=' + sha,
        '--output-style=static',
        ...options,
      ],
      false,
    );
    const output = result.stdout + '\n' + result.stderr;
    expect(result.exitCode, output).toBe(1);
    const failed = output.split('Failed tasks:')[1] ?? '';
    expect(
      [...failed.matchAll(/^- (.+:breaking)\s*$/gm)]
        .map(([, task]) => task)
        .sort(),
      output,
    ).toEqual(['catalog:breaking', 'inventory:breaking']);
    return output;
  };
  const output = await compare([
    '--format=json',
    '--reportFile=dist/reports/{protocol}/{projectName}.json',
  ]);

  const reports = [
    {
      protocol: 'asyncapi',
      project: 'events',
      baseline: { kind: 'git', identifier: sha },
      engine: { name: '@asyncapi/diff', version: '0.6.1' },
      policy: { mode: 'warn', unclassified: 'warn' },
      decision: 'warn',
      success: true,
      finding: {
        classification: 'breaking',
        action: 'warn',
        location: '/channels/statusChanged/address',
        before: 'status.changed',
        after: 'status.updated',
      },
    },
    {
      protocol: 'openapi',
      project: 'catalog',
      baseline: { kind: 'git', sha },
      engine: { name: 'oasdiff', version: '1.46.0' },
      policy: { mode: 'enforce' },
      decision: 'fail',
      success: false,
      finding: {
        classification: 'breaking',
        action: 'fail',
        ruleId: 'api-path-removed-without-deprecation',
        severity: 'error',
        location: 'GET /status',
      },
    },
    {
      protocol: 'protobuf',
      project: 'inventory',
      baseline: sha,
      engine: { name: 'buf', version: '1.76.0' },
      policy: { mode: 'enforce' },
      decision: 'fail',
      success: false,
      finding: {
        classification: 'breaking',
        action: 'fail',
        ruleId: 'FIELD_SAME_TYPE',
        native: expect.objectContaining({ type: 'FIELD_SAME_TYPE' }),
      },
    },
  ];
  for (const { finding, ...report } of reports) {
    const path = join(
      workspace,
      'dist/reports',
      report.protocol,
      report.project + '.json',
    );
    const contents = await readFile(path, 'utf8');
    expect(JSON.parse(contents), output).toMatchObject({
      ...report,
      status: 'breaking',
      findings: expect.arrayContaining([expect.objectContaining(finding)]),
    });
  }

  const text = await compare(['--format=text']);
  expect(text).toMatch(/AsyncAPI events: breaking .*decision: warn/);
  expect(text).toContain('OpenAPI breaking for "catalog": breaking (fail)');
  expect(text).toContain(
    `protobuf:inventory: breaking against ${sha} (decision: fail, policy: enforce)`,
  );
}
