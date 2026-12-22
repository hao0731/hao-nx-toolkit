import { execa } from 'execa';
import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const adapter = '@hao-nx-toolkit/openapi-go';
const core = '@hao-nx-toolkit/openapi';
const nxVersion = process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0';
const manager = process.env.TOOLKIT_E2E_NPM === 'true' ? 'npm' : 'pnpm';
const timeout = 240_000;
const project = 'shipping-server';
const output = 'libs/server with spaces/nested/generated [Go]';
const artifact = `${output}/server.gen.go`;
let temp: string;
let workspace: string;
let nx: string;
let env: NodeJS.ProcessEnv;

async function command(
  program: string,
  args: string[],
  code = 0,
  cwd = workspace,
) {
  let result;
  try {
    const { stdout, stderr } = await exec(program, args, {
      cwd,
      env,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    result = { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as Error & {
      code?: number;
      stdout?: string;
      stderr?: string;
    };
    if (typeof failure.code !== 'number') throw error;
    result = failure;
  }
  expect(
    result.code,
    `${program} ${args.join(' ')}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
  ).toBe(code);
  return {
    stdout: result.stdout ?? '',
    all: (result.stdout ?? '') + (result.stderr ?? ''),
  };
}

async function pkg(name: 'pnpm' | 'npm', args: string[], cwd = workspace) {
  // Resolve package-manager shims from PATH, including .cmd launchers on Windows.
  await execa(name, args, {
    cwd,
    env,
    extendEnv: false,
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  });
}

function runNx(args: string[], code = 0) {
  return command(process.execPath, [nx, ...args], code);
}

function git(...args: string[]) {
  return command('git', args);
}

function write(path: string, content: Buffer | string) {
  const absolute = join(workspace, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
}

function snapshot(base: string) {
  const root = join(workspace, base);
  if (!existsSync(root)) return {};
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [path, readFileSync(path)];
      }),
  );
}

async function install(withCore: boolean) {
  write(
    'package.json',
    JSON.stringify({
      name: 'openapi-go-fixture',
      private: true,
      devDependencies: {
        nx: nxVersion,
        [adapter]: 'file:../openapi-go.tgz',
        ...(withCore
          ? { [core]: 'file:../openapi.tgz', '@redocly/cli': '2.97.0' }
          : {}),
      },
    }),
  );
  await pkg(
    manager,
    manager === 'pnpm'
      ? [
          'install',
          // The second install adds Core to the disposable consumer's manifest.
          '--no-frozen-lockfile',
          '--strict-peer-dependencies',
          '--store-dir',
          join(temp, 'store'),
        ]
      : ['install', '--no-fund', '--no-audit', '--strict-peer-deps'],
  );
  const manifest = createRequire(join(workspace, 'package.json')).resolve(
    'nx/package.json',
  );
  expect(manifest).toContain(join(workspace, 'node_modules'));
  const installed = JSON.parse(readFileSync(manifest, 'utf8'));
  expect(installed.version).toBe(nxVersion);
  nx = join(dirname(manifest), installed.bin.nx);
}

beforeAll(async () => {
  if (!/^(?:23\.(?:[2-9]|\d{2,})|24\.\d+)\.\d+$/.test(nxVersion))
    throw new Error(
      `Set TOOLKIT_E2E_NX_VERSION to an exact supported version. Got ${nxVersion}.`,
    );
  console.info(
    `Installed-package compatibility: OpenAPI Go, Nx ${nxVersion}, ${manager}`,
  );
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'openapi-go-')));
  workspace = join(temp, 'workspace');
  mkdirSync(workspace);
  env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('NX_') || key === 'NODE_PATH') delete env[key];
  }
  const npmrc = join(temp, 'npmrc');
  writeFileSync(npmrc, 'registry=https://registry.npmjs.org/\n');
  Object.assign(env, {
    npm_config_userconfig: npmrc,
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    NX_NO_CLOUD: 'true',
    FORCE_COLOR: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  });
  const version = await command('oapi-codegen', ['-version']);
  expect(version.all).toMatch(/^v2\.9\.0\s*$/m);
  for (const name of ['openapi', 'openapi-go']) {
    await pkg(
      'pnpm',
      ['pack', '--out', join(temp, `${name}.tgz`)],
      join(repository, 'packages', name),
    );
  }
  write(
    'nx.json',
    JSON.stringify({ analytics: false, neverConnectToCloud: true }),
  );
  if (manager === 'pnpm')
    write('pnpm-workspace.yaml', 'packages: []\nallowBuilds:\n  nx: true\n');
  write('.gitignore', '/node_modules/\n/.nx/\n/dist/\n');
  await git('init', '-q');
}, timeout);

afterAll(() => {
  if (temp) rmSync(temp, { recursive: true, force: true });
});

it(
  'diagnoses the missing Core peer before writing, then loads both coordinated tarballs',
  async () => {
    await install(false);
    expect(existsSync(join(workspace, 'node_modules', core))).toBe(false);
    const before = readFileSync(join(workspace, 'nx.json'));
    const failed = await runNx(
      ['generate', `${adapter}:init`, '--no-interactive'],
      1,
    );
    expect(failed.all).toContain(`Run pnpm nx add ${core}`);
    expect(readFileSync(join(workspace, 'nx.json'))).toEqual(before);

    await install(true);
    const local = createRequire(join(workspace, 'package.json'));
    const published = local(`${core}/package.json`);
    const go = local(`${adapter}/package.json`);
    expect(go).toMatchObject({
      version: published.version,
      peerDependencies: {
        nx: '^23.2.0 || ^24.0.0',
        [core]: `^${published.version}`,
      },
    });
    await runNx([
      'generate',
      `${core}:init`,
      '--skipInstall',
      '--no-interactive',
    ]);
    await runNx(['generate', `${adapter}:init`, '--no-interactive']);

    const configuration = JSON.parse(
      readFileSync(join(workspace, 'nx.json'), 'utf8'),
    );
    configuration.plugins = [
      { plugin: core, options: { bundleTargetName: 'assemble' } },
      {
        plugin: adapter,
        options: {
          codegenTargetName: 'generate-go',
          checkGeneratedTargetName: 'verify-go',
        },
      },
    ];
    write('nx.json', JSON.stringify(configuration));
    await runNx([
      'generate',
      `${core}:contract`,
      '--name=shipping-api',
      '--layout=single',
      '--no-interactive',
    ]);
    const generator = [
      'generate',
      `${adapter}:server`,
      '--contract=shipping-api',
      `--name=${project}`,
      '--directory=libs/server with spaces',
      '--outputDirectory=nested\\generated [Go]',
      '--no-interactive',
    ];
    await runNx([...generator, '--dry-run']);
    expect(existsSync(join(workspace, 'libs/server with spaces'))).toBe(false);
    await runNx(generator);
    const scaffold = snapshot('libs');
    await runNx(generator);
    expect(snapshot('libs')).toEqual(scaffold);
    const result = await runNx([
      'run',
      `${project}:generate-go`,
      '--output-style=static',
    ]);
    expect(result.all).toContain('shipping-api:assemble');
    expect(readFileSync(join(workspace, artifact), 'utf8')).toContain(
      'type StrictServerInterface interface',
    );
  },
  timeout,
);

it(
  'blocks warm and uncached codegen under a malformed Go ancestor until it is repaired',
  async () => {
    const originalNxJson = readFileSync(join(workspace, 'nx.json'));
    const configuration = JSON.parse(originalNxJson.toString());
    const registration = configuration.plugins.find(
      ({ plugin }: { plugin: string }) => plugin === adapter,
    );
    registration.options.onGraphError = 'report';
    const parent = 'libs/ancestor-ownership';
    const child = parent + '/client';
    const marker = parent + '/openapi-go.json';
    const childArtifact = child + '/generated/client.gen.go';
    const manifest = {
      contract: 'shipping-api',
      config: 'oapi-codegen.yaml',
      outputDirectory: 'generated',
      generatedMode: 'ephemeral',
    };
    const parentManifest = JSON.stringify({
      ...manifest,
      outputDirectory: 'isolated',
    });
    const generation = [
      'run',
      'ancestor-client:generate-go',
      '--output-style=static',
    ];
    const check = ['run', 'ancestor-contracts:check', '--output-style=static'];
    try {
      write('nx.json', JSON.stringify(configuration));
      write(
        'ancestor-contracts/project.json',
        JSON.stringify({
          name: 'ancestor-contracts',
          targets: {
            check: { executor: adapter + ':check-graph', cache: false },
          },
        }),
      );
      write(parent + '/project.json', '{"name":"ancestor-parent"}');
      write(marker, parentManifest);
      write(
        parent + '/oapi-codegen.yaml',
        'package: parent\ngenerate: {client: true}\noutput: isolated/client.gen.go\n',
      );
      write(child + '/project.json', '{"name":"ancestor-client"}');
      write(child + '/openapi-go.json', JSON.stringify(manifest));
      write(
        child + '/oapi-codegen.yaml',
        'package: client\ngenerate: {client: true}\noutput: generated/client.gen.go\n',
      );

      await runNx(check);
      await runNx(generation);
      const generated = readFileSync(join(workspace, childArtifact), 'utf8');
      expect(generated).toContain('func NewClient(');
      rmSync(join(workspace, childArtifact));
      const restored = await runNx(generation);
      expect(restored.all).toMatch(
        /ancestor-client:generate-go.*\[local cache\]/,
      );
      expect(readFileSync(join(workspace, childArtifact), 'utf8')).toBe(
        generated,
      );

      write(
        childArtifact,
        generated + '\n// Keep these bytes while ownership is unresolved.\n',
      );
      const before = snapshot(child + '/generated');
      write(marker, '{');
      const projects = await runNx(['show', 'projects', '--json']);
      expect(JSON.parse(projects.stdout)).toEqual(
        expect.arrayContaining([
          'ancestor-client',
          'ancestor-parent',
          'shipping-api',
        ]),
      );
      const failure = await runNx(check, 1);
      expect(failure.all).toContain('OPENAPI_GO_GRAPH_MANIFEST');
      expect(failure.all).toContain(marker);
      expect(failure.all).toContain('Fix the JSON syntax');
      for (const args of [generation, [...generation, '--skip-nx-cache']]) {
        const blocked = await runNx(args, 1);
        expect(blocked.all).toContain('cannot establish ownership');
        expect(blocked.all).toContain(marker);
        expect(blocked.all).not.toMatch(
          /ancestor-client:generate-go.*\[local cache\]/,
        );
        expect(snapshot(child + '/generated')).toEqual(before);
      }
      await runNx(['run', project + ':generate-go', '--output-style=static']);

      write(marker, parentManifest);
      await runNx(check);
      const repaired = await runNx([
        'show',
        'project',
        'ancestor-client',
        '--json',
      ]);
      expect(
        JSON.parse(repaired.stdout).metadata?.contractDiagnostics,
      ).toBeUndefined();
      await runNx([...generation, '--skip-nx-cache']);
      expect(readFileSync(join(workspace, childArtifact), 'utf8')).toBe(
        generated,
      );
    } finally {
      rmSync(join(workspace, parent), { recursive: true, force: true });
      rmSync(join(workspace, 'ancestor-contracts'), {
        recursive: true,
        force: true,
      });
      write('nx.json', originalNxJson);
    }
  },
  timeout,
);

it(
  'blocks warm and uncached Go generation when a co-located Protobuf target reserves nested output',
  async () => {
    const originalNxJson = readFileSync(join(workspace, 'nx.json'));
    const configuration = JSON.parse(originalNxJson.toString());
    const registration = configuration.plugins.find(
      ({ plugin }: { plugin: string }) => plugin === adapter,
    );
    const client = 'libs/multi-protocol-client';
    const marker = client + '/protobuf.codegen.json';
    const clientArtifact = client + '/generated/client.gen.go';
    const generation = [
      'run',
      'multi-protocol-client:generate-go',
      '--output-style=static',
    ];
    const check = [
      'run',
      'multi-protocol-check:check',
      '--output-style=static',
    ];
    const configureForeignOutput = (output: string) =>
      write(
        client + '/project.json',
        JSON.stringify({
          name: 'multi-protocol-client',
          targets: {
            'gen-proto': {
              executor: '@hao-nx-toolkit/protobuf:codegen',
              outputs: ['{projectRoot}/' + output],
            },
          },
        }),
      );
    const showClient = async () => {
      const result = await runNx([
        'show',
        'project',
        'multi-protocol-client',
        '--json',
      ]);
      return JSON.parse(result.stdout);
    };
    try {
      write(
        'multi-protocol-check/project.json',
        JSON.stringify({
          name: 'multi-protocol-check',
          targets: {
            check: { executor: adapter + ':check-graph', cache: false },
          },
        }),
      );
      write(
        client + '/openapi-go.json',
        JSON.stringify({
          contract: 'shipping-api',
          config: 'oapi-codegen.yaml',
          outputDirectory: 'generated',
          generatedMode: 'ephemeral',
        }),
      );
      write(
        client + '/oapi-codegen.yaml',
        'package: client\ngenerate: {client: true}\noutput: generated/client.gen.go\n',
      );
      // Model the foreign target as seen by Go without installing another plugin.
      write(
        marker,
        JSON.stringify({
          contract: 'inventory',
          config: 'buf.gen.yaml',
          outputDirectory: 'protobuf',
          generatedMode: 'ephemeral',
        }),
      );
      configureForeignOutput('protobuf');
      await runNx(check);
      await runNx(generation);
      const generated = readFileSync(join(workspace, clientArtifact), 'utf8');
      expect(generated).toContain('func NewClient(');
      rmSync(join(workspace, clientArtifact));
      const replay = await runNx(generation);
      expect(replay.all).toMatch(
        /multi-protocol-client:generate-go.*\[local cache\]/,
      );
      expect(readFileSync(join(workspace, clientArtifact), 'utf8')).toBe(
        generated,
      );

      write(clientArtifact, generated + '\n// Keep this Go output.\n');
      const before = snapshot(client + '/generated');
      configureForeignOutput('generated/rpc');
      const collision =
        'overlaps reserved output "' +
        client +
        '/generated/rpc" from "' +
        marker +
        '" for "multi-protocol-client:gen-proto"';

      const defaultBlocked = await runNx(generation, 1);
      expect(defaultBlocked.all).toContain(collision);
      expect(snapshot(client + '/generated')).toEqual(before);

      registration.options.onGraphError = 'report';
      write('nx.json', JSON.stringify(configuration));
      expect((await showClient()).metadata?.contractDiagnostics).toEqual({
        'openapi-go': [
          {
            plugin: adapter,
            project: 'multi-protocol-client',
            file: client + '/openapi-go.json',
            code: 'OPENAPI_GO_GRAPH_DEPENDENCY',
            message: expect.stringContaining(collision),
          },
        ],
      });
      const failedCheck = await runNx(check, 1);
      expect(failedCheck.all).toContain('OPENAPI_GO_GRAPH_DEPENDENCY');
      expect(failedCheck.all).toContain(collision);
      for (const args of [generation, [...generation, '--skip-nx-cache']]) {
        const blocked = await runNx(args, 1);
        expect(blocked.all).toContain(collision);
        expect(blocked.all).not.toMatch(
          /multi-protocol-client:generate-go.*\[local cache\]/,
        );
        expect(snapshot(client + '/generated')).toEqual(before);
      }

      const graph = JSON.parse(
        (await runNx(['graph', '--print'])).stdout,
      ).graph;
      expect(graph.dependencies['multi-protocol-client']).toContainEqual({
        source: 'multi-protocol-client',
        target: 'shipping-api',
        type: 'implicit',
      });
      await runNx(['run', project + ':generate-go', '--output-style=static']);

      configureForeignOutput('protobuf');
      await runNx(check);
      expect(
        (await showClient()).metadata?.contractDiagnostics,
      ).toBeUndefined();
      await runNx([...generation, '--skip-nx-cache']);
      expect(readFileSync(join(workspace, clientArtifact), 'utf8')).toBe(
        generated,
      );
    } finally {
      rmSync(join(workspace, client), { recursive: true, force: true });
      rmSync(join(workspace, 'multi-protocol-check'), {
        recursive: true,
        force: true,
      });
      write('nx.json', originalNxJson);
    }
  },
  timeout,
);

it(
  'builds a committed strict Echo v5 server with a model and checks its generated output',
  async () => {
    await runNx([
      'generate',
      `${core}:contract`,
      '--name=echo-api',
      '--directory=contracts/echo-api',
      '--layout=single',
      '--no-interactive',
    ]);
    write(
      'contracts/echo-api/openapi.yaml',
      `openapi: 3.0.3
info:
  title: Echo API
  version: 1.0.0
  license: { name: MIT, url: 'https://opensource.org/license/mit' }
servers: [{ url: 'https://api.example.org' }]
security: []
paths:
  /status:
    get:
      operationId: getStatus
      summary: Get API status
      responses:
        '200':
          description: Current status
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Status' }
        '400':
          description: Invalid request
components:
  schemas:
    Status:
      type: object
      required: [message]
      properties:
        message: { type: string }
`,
    );
    await runNx([
      'generate',
      `${adapter}:server`,
      '--contract=echo-api',
      '--framework=echo5',
      '--no-interactive',
    ]);
    await runNx([
      'run',
      'echo-api-server-go:generate-go',
      '--output-style=static',
    ]);
    const directory = 'libs/generated/go/echo-api-server-go';
    const file = `${directory}/generated/server.gen.go`;
    const generated = readFileSync(join(workspace, file), 'utf8');
    expect(generated).toContain('"github.com/labstack/echo/v5"');
    expect(generated).toContain('type Status struct');
    expect(generated).toContain('type StrictServerInterface interface');

    const module = join(workspace, directory);
    await command('go', ['mod', 'init', 'example.com/echo-api'], 0, module);
    await command(
      'go',
      [
        'get',
        'github.com/labstack/echo/v5@v5.5.0',
        'github.com/oapi-codegen/runtime@v1.10.0',
      ],
      0,
      module,
    );
    await command('go', ['build', './generated'], 0, module);
    await git('add', '--', file);
    await runNx(['run', 'echo-api-server-go:verify-go']);
  },
  timeout,
);

it(
  'generates Echo v5 handlers without a strict wrapper when strict is disabled',
  async () => {
    await runNx([
      'generate',
      `${adapter}:server`,
      '--contract=shipping-api',
      '--name=shipping-echo',
      '--framework=echo5',
      '--strict=false',
      '--no-interactive',
    ]);
    await runNx(['run', 'shipping-echo:generate-go', '--output-style=static']);
    const generated = readFileSync(
      join(
        workspace,
        'libs/generated/go/shipping-echo/generated/server.gen.go',
      ),
      'utf8',
    );
    expect(generated).toContain('"github.com/labstack/echo/v5"');
    expect(generated).toContain('func RegisterHandlers(');
    expect(generated).toContain('GetStatus(ctx *echo.Context');
    expect(generated).not.toContain('StrictServerInterface');
    expect(generated).not.toContain('NewStrictHandler');
  },
  timeout,
);

it(
  'detects drift without rewriting output bytes or the Git index',
  async () => {
    const generated = readFileSync(join(workspace, artifact));

    async function verify(diagnostic?: string) {
      const outputBefore = snapshot(output);
      const indexBefore = (await git('ls-files', '--stage')).stdout;
      const result = await runNx(
        ['run', `${project}:verify-go`, '--output-style=static'],
        diagnostic ? 1 : 0,
      );
      expect(result.all).toContain('shipping-api:assemble');
      expect(result.all).not.toContain(`> nx run ${project}:generate-go`);
      if (diagnostic) {
        expect(result.all).toContain(diagnostic);
        expect(result.all).toContain(`nx run ${project}:generate-go`);
      }
      expect(snapshot(output)).toEqual(outputBefore);
      expect((await git('ls-files', '--stage')).stdout).toBe(indexBefore);
    }

    await verify('Untracked: "server.gen.go"');
    await git('add', '--', artifact);
    await verify();
    write(
      artifact,
      Buffer.concat([generated, Buffer.from('\n// local edit\n')]),
    );
    await verify('Modified: "server.gen.go"');
    write(artifact, generated);
    write(`${output}/stale/old.go`, 'package shippingserver\n');
    await verify('Unexpected: "stale/old.go"');
    rmSync(join(workspace, output, 'stale'), { recursive: true });
    rmSync(join(workspace, artifact));
    await verify('Missing: "server.gen.go"');
    write(artifact, generated);
  },
  timeout,
);

it(
  'preserves previous output when a requested generation tool is unavailable',
  async () => {
    const previous = snapshot(output);
    const failure = await runNx(
      [
        'run',
        `${project}:generate-go`,
        '--binary=missing-tools/oapi-codegen',
        '--output-style=static',
      ],
      1,
    );
    expect(failure.all).toMatch(/missing-tools[/\\]oapi-codegen/);
    expect(snapshot(output)).toEqual(previous);
  },
  timeout,
);

it(
  'protects handwritten files when a warm codegen cache could restore the directory',
  async () => {
    const directory = 'libs/cache-server';
    const generatedDirectory = `${directory}/generated`;
    const generatedFile = `${generatedDirectory}/server.gen.go`;
    const configurationPath = `${directory}/project.json`;
    const command = [
      'run',
      'cache-server:generate-go',
      '--output-style=static',
    ];
    await runNx([
      'generate',
      `${adapter}:server`,
      '--contract=shipping-api',
      '--name=cache-server',
      `--directory=${directory}`,
      '--no-interactive',
    ]);
    await runNx(command);
    const generated = readFileSync(join(workspace, generatedFile));
    rmSync(join(workspace, generatedFile));
    const replay = await runNx(command);
    expect(replay.all).toMatch(/generate-go.*\[local cache\]/);
    expect(readFileSync(join(workspace, generatedFile))).toEqual(generated);

    const file = `${generatedDirectory}/manual.go`;
    const original = readFileSync(join(workspace, configurationPath));
    const configuration = JSON.parse(original.toString());
    const uncachedConfiguration = JSON.stringify({
      ...configuration,
      targets: {
        ...configuration.targets,
        'generate-go': {
          ...configuration.targets?.['generate-go'],
          cache: false,
        },
      },
    });
    const sources = [
      'package cache_server\nconst Owner = "edited"\n',
      '// Code generated by oapi-codegen-helper DO NOT EDIT.\npackage cache_server\n',
      '// Code generated by oapi-codegen.example.org/other DO NOT EDIT.\npackage cache_server\n',
    ];
    for (const source of sources) {
      write(configurationPath, original);
      write(file, source);
      rmSync(join(workspace, generatedFile));
      const previous = snapshot(generatedDirectory);

      const blocked = await runNx(command, 1);
      expect(blocked.all).toMatch(/cache.*unmanaged.*manual\.go/i);
      expect(snapshot(generatedDirectory)).toEqual(previous);

      write(configurationPath, uncachedConfiguration);
      await runNx(command);
      expect(snapshot(generatedDirectory)).toEqual({
        ...previous,
        [join(workspace, generatedFile)]: generated,
      });
    }
  },
  timeout,
);

it(
  'blocks a second contract from writing a bundle inside an exclusive Go output',
  async () => {
    await runNx([
      'generate',
      `${core}:contract`,
      '--name=audit',
      '--layout=single',
      '--no-interactive',
    ]);
    const directory = 'libs/audit-ownership';
    await runNx([
      'generate',
      `${adapter}:client`,
      '--contract=shipping-api',
      '--name=audit-ownership-client',
      `--directory=${directory}`,
      '--outputDirectory=audit',
      '--no-interactive',
    ]);
    await runNx([
      'run',
      'audit-ownership-client:generate-go',
      '--output-style=static',
    ]);
    const previous = snapshot(directory + '/audit');
    expect(Object.keys(previous)).toHaveLength(1);
    const original = readFileSync(join(workspace, 'nx.json'));
    const configuration = JSON.parse(original.toString());
    const coreRegistration = configuration.plugins.find(
      ({ plugin }: { plugin: string }) => plugin === core,
    );
    expect(coreRegistration).toBeDefined();
    coreRegistration.options.bundleDirectory = directory;
    try {
      write('nx.json', JSON.stringify(configuration));
      for (const task of [
        'audit:assemble',
        'audit-ownership-client:generate-go',
      ]) {
        const blocked = await runNx(['run', task, '--output-style=static'], 1);
        expect(blocked.all).toContain(
          `Go output directory "${directory}/audit" overlaps the contract bundle "${directory}/audit/openapi.yaml" for "audit:assemble"`,
        );
        expect(snapshot(directory + '/audit')).toEqual(previous);
      }
    } finally {
      write('nx.json', original);
    }
  },
  timeout,
);

it(
  'rejects scaffolding that overlaps an unbuilt bundle and leaves the graph usable',
  async () => {
    const audit = 'audit-preflight';
    await runNx([
      'generate',
      `${core}:contract`,
      `--name=${audit}`,
      '--layout=single',
      '--no-interactive',
    ]);
    const directory = 'libs/audit-preflight';
    const name = 'audit-preflight-client';
    const bundle = `${directory}/${audit}/openapi.yaml`;
    const original = readFileSync(join(workspace, 'nx.json'));
    const configuration = JSON.parse(original.toString());
    const coreRegistration = configuration.plugins.find(
      ({ plugin }: { plugin: string }) => plugin === core,
    );
    expect(coreRegistration).toBeDefined();
    coreRegistration.options.bundleDirectory = directory;
    write('nx.json', JSON.stringify(configuration));
    try {
      const before = await runNx(['show', 'projects', '--json']);
      expect(JSON.parse(before.stdout)).toContain(audit);
      expect(existsSync(join(workspace, directory))).toBe(false);
      const args = [
        'generate',
        `${adapter}:client`,
        '--contract=shipping-api',
        `--name=${name}`,
        `--directory=${directory}`,
        '--no-interactive',
      ];
      for (const flags of [[], ['--dry-run']]) {
        const blocked = await runNx(
          [...args, `--outputDirectory=${audit}`, ...flags],
          1,
        );
        expect(blocked.all).toContain(bundle);
        expect(blocked.all).toContain(`${audit}:assemble`);
        expect(blocked.all).toContain('Choose a separate Go output directory');
        expect(existsSync(join(workspace, directory))).toBe(false);
      }
      const after = await runNx(['show', 'projects', '--json']);
      expect(JSON.parse(after.stdout).sort()).toEqual(
        JSON.parse(before.stdout).sort(),
      );

      await runNx([...args, '--outputDirectory=generated']);
      const generated = await runNx(['show', 'project', name, '--json']);
      expect(
        JSON.parse(generated.stdout).targets['generate-go'].outputs,
      ).toEqual(['{projectRoot}/generated']);
    } finally {
      write('nx.json', original);
    }
  },
  timeout,
);

it.each([
  { directory: 'libs/reverse preflight [Go]', nested: '', legacy: false },
  {
    directory: 'libs/reverse preflight plain',
    nested: '/out (Go)',
    legacy: true,
  },
])(
  'protects Go outputs when a contract follows setup %j',
  async ({ directory, nested, legacy: legacyOutput }) => {
    const bundleDirectory = directory + nested;
    const owns = 'claimed-client';
    const name = 'generated';
    const reservedOutput = `${bundleDirectory}/${name}`;
    const generatorRoot = legacyOutput
      ? `${reservedOutput}/proposed`
      : 'contracts/reverse-preflight';
    const adoptedRoot = legacyOutput
      ? `${reservedOutput}/legacy`
      : 'contracts/legacy-reverse';
    const spec = `${adoptedRoot}/legacy.yaml`;
    const document =
      'openapi: 3.0.3\ninfo: { title: Legacy, version: 1.0.0 }\npaths: {}\n';
    const original = readFileSync(join(workspace, 'nx.json'));
    const configuration = JSON.parse(original.toString());
    const coreRegistration = configuration.plugins.find(
      ({ plugin }: { plugin: string }) => plugin === core,
    );
    expect(coreRegistration).toBeDefined();
    coreRegistration.options.bundleDirectory = legacyOutput
      ? 'dist/contracts'
      : bundleDirectory;
    write('nx.json', JSON.stringify(configuration));
    write(spec, document);
    try {
      if (legacyOutput) {
        write(
          `${directory}/project.json`,
          JSON.stringify({
            name: owns,
            targets: {
              'generate-go': {
                command: 'node --version',
                outputs: [`{projectRoot}${nested}/${name}`],
              },
            },
          }),
        );
      } else {
        await runNx([
          'generate',
          `${adapter}:client`,
          '--contract=shipping-api',
          `--name=${owns}`,
          `--directory=${directory}`,
          `--outputDirectory=${(nested ? nested.slice(1) + '/' : '') + name}`,
          '--no-interactive',
        ]);
      }
      const before = JSON.parse(
        (await runNx(['show', 'projects', '--json'])).stdout,
      ).sort();
      expect(before).toContain(owns);
      const generated = snapshot(directory);
      const legacy = snapshot(adoptedRoot);
      expect(existsSync(join(workspace, generatorRoot))).toBe(false);
      for (const [generator, root, flags] of [
        ['contract', generatorRoot, []],
        ['adopt', adoptedRoot, ['--entry=legacy.yaml']],
      ] as const) {
        const rejected = await runNx(
          [
            'generate',
            `${core}:${generator}`,
            `--name=${name}`,
            `--directory=${root}`,
            ...flags,
            '--no-interactive',
          ],
          1,
        );
        expect(rejected.all).toContain(
          legacyOutput ? root : `${reservedOutput}/openapi.yaml`,
        );
        expect(rejected.all).toContain(`${owns}:generate-go`);
        expect(rejected.all).toContain('Choose a separate bundleDirectory');
      }
      const reservedRoot = `${bundleDirectory}/${name}/contracts`;
      const reserved = await runNx(
        [
          'generate',
          `${core}:contract`,
          '--name=otherwise-safe',
          `--directory=${reservedRoot}`,
          '--no-interactive',
        ],
        1,
      );
      expect(reserved.all).toContain(reservedRoot);
      expect(reserved.all).toContain(`${owns}:generate-go`);
      expect(existsSync(join(workspace, reservedRoot))).toBe(false);
      expect(existsSync(join(workspace, generatorRoot))).toBe(false);
      expect(snapshot(adoptedRoot)).toEqual(legacy);
      expect(snapshot(directory)).toEqual(generated);
      expect(
        JSON.parse((await runNx(['show', 'projects', '--json'])).stdout).sort(),
      ).toEqual(before);

      const neighbor = 'generated-next';
      await runNx([
        'generate',
        `${core}:contract`,
        `--name=${neighbor}`,
        `--directory=${directory}/neighbors`,
        '--no-interactive',
      ]);
      expect(
        JSON.parse((await runNx(['show', 'projects', '--json'])).stdout).sort(),
      ).toEqual([...before, neighbor].sort());
      expect(snapshot(directory)).toMatchObject(generated);
    } finally {
      write('nx.json', original);
      for (const root of [directory, generatorRoot, adoptedRoot]) {
        rmSync(join(workspace, root), { recursive: true, force: true });
      }
    }
  },
  timeout,
);

it.each([
  {
    name: 'marked-root',
    directory: '[generated] {Go,other}',
    outputDirectory: 'generated [client] {go,other}',
  },
  {
    name: 'marked-output',
    directory: 'libs/marked-output',
    outputDirectory: '!generated',
  },
])(
  'restores literal $name outputs and rehashes the consumer after they change',
  async ({ name, directory, outputDirectory }) => {
    const generated = `${directory}/${outputDirectory}/client.gen.go`;
    const consumer = `${name}-consumer`;
    const consumerRoot = `apps/${consumer}`;
    const buildOutput = `dist/${consumer}.txt`;
    write(
      `${consumerRoot}/project.json`,
      JSON.stringify({
        name: consumer,
        targets: {
          build: {
            command: `node ${consumerRoot}/read.cjs`,
            cache: true,
            inputs: ['{projectRoot}/read.cjs'],
            outputs: [`{workspaceRoot}/${buildOutput}`],
          },
        },
      }),
    );
    write(
      `${consumerRoot}/read.cjs`,
      `const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
` +
        `mkdirSync('dist', { recursive: true });
` +
        `writeFileSync(${JSON.stringify(buildOutput)}, readFileSync(${JSON.stringify(generated)}));
`,
    );
    await runNx([
      'generate',
      `${adapter}:client`,
      '--contract=shipping-api',
      `--name=${name}`,
      `--directory=${directory}`,
      `--outputDirectory=${outputDirectory}`,
      '--generatedMode=ephemeral',
      '--no-interactive',
    ]);
    await runNx([
      'generate',
      `${adapter}:connect`,
      `--consumer=${consumer}`,
      `--generated=${name}`,
      '--targets=build',
      '--no-interactive',
    ]);

    const build = () =>
      runNx(['run', `${consumer}:build`, '--output-style=static']);
    await build();
    const previous = readFileSync(join(workspace, generated));
    expect(readFileSync(join(workspace, buildOutput))).toEqual(previous);
    rmSync(join(workspace, generated));
    rmSync(join(workspace, buildOutput));
    const replay = await build();
    expect(replay.all).toMatch(
      new RegExp(`${name}:generate-go.*\\[local cache\\]`),
    );
    expect(readFileSync(join(workspace, generated))).toEqual(previous);
    expect(readFileSync(join(workspace, buildOutput))).toEqual(previous);

    const config = `${directory}/oapi-codegen.yaml`;
    write(
      config,
      readFileSync(join(workspace, config), 'utf8').replace(
        /^package: .+$/m,
        'package: refreshed',
      ),
    );
    const refreshed = await build();
    expect(refreshed.all).not.toMatch(
      new RegExp(`${consumer}:build.*\\[.*cache`),
    );
    const current = readFileSync(join(workspace, generated));
    expect(current.toString()).toMatch(/^package refreshed$/m);
    expect(readFileSync(join(workspace, buildOutput))).toEqual(current);
  },
  timeout,
);

it.each([
  { directory: '!unsupported-go', outputDirectory: 'generated' },
  { directory: 'libs/unsupported-go', outputDirectory: 'out (Go)' },
])(
  'refuses unsafe cache output settings %j before a generation task can run',
  async ({ directory, outputDirectory }) => {
    const name = 'unsupported-go';
    write(`${directory}/project.json`, JSON.stringify({ name }));
    write(
      `${directory}/openapi-go.json`,
      JSON.stringify({
        contract: 'shipping-api',
        config: 'oapi-codegen.yaml',
        outputDirectory,
        generatedMode: 'committed',
      }),
    );
    write(
      `${directory}/oapi-codegen.yaml`,
      `package: unsupported\noutput: ${outputDirectory}/client.gen.go\n`,
    );
    const before = snapshot(directory);
    try {
      const result = await runNx(['show', 'projects', '--json'], 1);
      expect(result.all).toContain(
        `"${directory}/${outputDirectory}" cannot be safely cached on Nx 23.2.`,
      );
      expect(snapshot(directory)).toEqual(before);
    } finally {
      rmSync(join(workspace, directory), { recursive: true, force: true });
    }
    await runNx(['show', 'projects', '--json']);
  },
  timeout,
);

it(
  'rejects a project configuration file at the parent of an unbuilt bundle',
  async () => {
    await runNx([
      'generate',
      `${core}:contract`,
      '--name=project.json',
      '--directory=contracts/manifest-preflight',
      '--layout=single',
      '--no-interactive',
    ]);
    const directory = 'libs/manifest-preflight';
    const original = readFileSync(join(workspace, 'nx.json'));
    const configuration = JSON.parse(original.toString());
    const coreRegistration = configuration.plugins.find(
      ({ plugin }: { plugin: string }) => plugin === core,
    );
    expect(coreRegistration).toBeDefined();
    coreRegistration.options.bundleDirectory = directory;
    write('nx.json', JSON.stringify(configuration));
    try {
      const blocked = await runNx(
        [
          'generate',
          `${adapter}:models`,
          '--contract=shipping-api',
          `--directory=${directory}`,
          '--no-interactive',
        ],
        1,
      );
      expect(blocked.all).toContain(
        `Go scaffold file "${directory}/project.json" overlaps the contract bundle "${directory}/project.json/openapi.yaml" for "project.json:assemble"`,
      );
      expect(blocked.all).toContain('Choose a separate Go project directory');
      expect(existsSync(join(workspace, directory))).toBe(false);
      const graph = await runNx(['show', 'projects', '--json']);
      expect(JSON.parse(graph.stdout)).toContain('project.json');
    } finally {
      write('nx.json', original);
    }
  },
  timeout,
);

it(
  'rejects ignored Go scaffold files before writing while allowing ephemeral output',
  async () => {
    const directory = 'libs/ignore-preflight';
    const ignore = join(workspace, '.nxignore');
    const original = existsSync(ignore) ? readFileSync(ignore) : undefined;
    const graph = JSON.parse(
      (await runNx(['show', 'projects', '--json'])).stdout,
    ).sort();
    const generate = [
      'generate',
      `${adapter}:client`,
      '--contract=shipping-api',
      '--name=ignore-preflight',
      `--directory=${directory}`,
      '--generatedMode=ephemeral',
      '--no-interactive',
    ];
    try {
      for (const file of [
        'project.json',
        'openapi-go.json',
        'oapi-codegen.yaml',
        '.gitignore',
      ]) {
        const path = `${directory}/${file}`;
        write('.nxignore', `${original?.toString() ?? ''}\n/${path}\n`);
        const rejected = await runNx(generate, 1);
        expect(rejected.all).toContain(
          `Cannot write "${path}" because it is ignored by Nx`,
        );
        expect(existsSync(join(workspace, directory))).toBe(false);
        expect(
          JSON.parse(
            (await runNx(['show', 'projects', '--json'])).stdout,
          ).sort(),
        ).toEqual(graph);
      }
      write(
        '.nxignore',
        `${original?.toString() ?? ''}\n/${directory}/generated/\n`,
      );
      await runNx(generate);
      expect(
        JSON.parse((await runNx(['show', 'projects', '--json'])).stdout),
      ).toContain('ignore-preflight');
      expect(
        readFileSync(join(workspace, directory, '.gitignore'), 'utf8'),
      ).toContain('/generated/');
      expect(existsSync(join(workspace, directory, 'oapi-codegen.yaml'))).toBe(
        true,
      );
    } finally {
      if (original) write('.nxignore', original);
      else rmSync(ignore, { force: true });
      rmSync(join(workspace, directory), { recursive: true, force: true });
    }
  },
  timeout,
);

it.each(['!go-preflight', 'libs/preflight (Go)'])(
  'refuses to scaffold an unsafe Go cache path under %s',
  async (directory) => {
    const graph = JSON.parse(
      (await runNx(['show', 'projects', '--json'])).stdout,
    ).sort();
    const rejected = await runNx(
      [
        'generate',
        `${adapter}:client`,
        '--contract=shipping-api',
        '--name=unsafe-go-preflight',
        `--directory=${directory}`,
        '--no-interactive',
      ],
      1,
    );
    expect(rejected.all).toContain(
      `"${directory}/generated" cannot be safely cached on Nx 23.2`,
    );
    expect(existsSync(join(workspace, directory))).toBe(false);
    expect(
      JSON.parse((await runNx(['show', 'projects', '--json'])).stdout).sort(),
    ).toEqual(graph);
  },
  timeout,
);

it(
  'leaves workspace configuration unchanged when Go init would write an ignored file',
  async () => {
    const ignore = join(workspace, '.nxignore');
    const originalIgnore = existsSync(ignore)
      ? readFileSync(ignore)
      : undefined;
    const original = readFileSync(join(workspace, 'nx.json'));
    const configuration = JSON.parse(original.toString());
    configuration.plugins = configuration.plugins.filter(
      ({ plugin }: { plugin: string }) => plugin !== adapter,
    );
    const withoutGo = JSON.stringify(configuration);
    write('nx.json', withoutGo);
    write('.nxignore', `${originalIgnore?.toString() ?? ''}\n/nx.json\n`);
    try {
      const rejected = await runNx(
        ['generate', `${adapter}:init`, '--no-interactive'],
        1,
      );
      expect(rejected.all).toContain(
        'Cannot write "nx.json" because it is ignored by Nx',
      );
      expect(readFileSync(join(workspace, 'nx.json'), 'utf8')).toBe(withoutGo);
    } finally {
      if (originalIgnore) write('.nxignore', originalIgnore);
      else rmSync(ignore, { force: true });
      write('nx.json', original);
    }
  },
  timeout,
);

it(
  'builds a client with shared and same-package types and refreshes a cached entry after transitive edits',
  async () => {
    const originalWorkspace = workspace;
    const originalNx = nx;
    workspace = join(temp, 'entry-workspace');
    try {
      write(
        'nx.json',
        JSON.stringify({
          analytics: false,
          neverConnectToCloud: true,
          plugins: [core, adapter],
        }),
      );
      if (manager === 'pnpm') {
        write(
          'pnpm-workspace.yaml',
          'packages: []\nallowBuilds:\n  nx: true\n',
        );
      }
      write(
        '.gitignore',
        '/node_modules/\n/.nx/\n/dist/\n/shared-go/generated/\n',
      );
      await git('init', '-q');
      await install(true);

      write('go.mod', 'module example.com/entry\n\ngo 1.24.0\n');
      await command('go', ['get', 'github.com/oapi-codegen/runtime@v1.10.0']);
      const contract = (name: string, dependencies: string[] = []) => {
        write(
          `${name}/project.json`,
          JSON.stringify({
            name,
            implicitDependencies: dependencies,
            metadata: { openapi: { entry: 'openapi.yaml' } },
          }),
        );
        write(`${name}/redocly.yaml`, 'extends: [minimal]\n');
      };
      const header = (name: string) =>
        `openapi: 3.0.3\ninfo: { title: ${name}, version: 1.0.0 }\n`;
      contract('shared-contract');
      contract('status-contract', ['shared-contract']);
      write(
        'shared-contract/openapi.yaml',
        header('Shared error contract') +
          'paths: {}\n' +
          'components:\n' +
          '  schemas:\n' +
          '    Problem:\n' +
          '      type: object\n' +
          '      required: [message]\n' +
          '      properties: { message: { type: string } }\n',
      );
      write(
        'status-contract/openapi.yaml',
        header('Status client contract') +
          'paths:\n' +
          '  /status: { $ref: "./routes.yaml#/paths/~1status" }\n' +
          'components:\n' +
          '  schemas:\n' +
          '    LocalTrace: { type: string }\n' +
          '    TraceAlias: { $ref: "./trace.yaml#/components/schemas/LocalTrace" }\n',
      );
      write(
        'status-contract/routes.yaml',
        header('Status routes') +
          'paths:\n' +
          '  /status: { $ref: "./status.yaml#/paths/~1status" }\n',
      );
      write(
        'status-contract/trace.yaml',
        header('Local trace contract') +
          'paths: {}\n' +
          'components: { schemas: { LocalTrace: { type: string } } }\n',
      );
      const statusDocument = (type: string) =>
        header('Status operation') +
        `paths:
  /status:
    get:
      operationId: getStatus
      responses:
        '200':
          description: Current status
          content:
            application/json:
              schema: { type: ${type} }
        '400':
          description: Client error
          content:
            application/json:
              schema:
                $ref: '../shared-contract/openapi.yaml#/components/schemas/Problem'
`;
      write('status-contract/status.yaml', statusDocument('string'));

      const generatedProject = (
        name: string,
        contract: string,
        generatedMode: string,
        settings: string,
        source?: string,
      ) => {
        write(`${name}/project.json`, JSON.stringify({ name }));
        write(
          `${name}/openapi-go.json`,
          JSON.stringify({
            contract,
            generatedMode,
            outputDirectory: 'generated',
            config: 'oapi-codegen.yaml',
            source,
          }),
        );
        write(
          `${name}/oapi-codegen.yaml`,
          settings +
            '\noutput: generated/api.gen.go\noutput-options: { skip-prune: true }\n',
        );
      };
      generatedProject(
        'shared-go',
        'shared-contract',
        'ephemeral',
        'package: shared\ngenerate: { models: true }',
      );
      const clientConfig =
        'package: status\ngenerate: { client: true, models: true }\n' +
        'import-mapping:\n  ./trace.yaml: "-"\n' +
        '  ../shared-contract/openapi.yaml: example.com/entry/shared-go/generated\n';
      generatedProject(
        'status-go',
        'status-contract',
        'committed',
        clientConfig,
        'entry',
      );
      write(
        'app/project.json',
        JSON.stringify({
          name: 'entry-app',
          targets: {
            build: {
              command: 'go build -o dist/entry-app ./app',
              dependsOn: [
                { projects: ['shared-go', 'status-go'], target: 'codegen' },
              ],
            },
          },
        }),
      );
      write(
        'app/main.go',
        `package main
import (
  shared "example.com/entry/shared-go/generated"
  status "example.com/entry/status-go/generated"
)
var _ *shared.Problem = (status.GetStatusResponse{}).JSON400
var _ status.TraceAlias = status.LocalTrace("trace")
func main() {}
`,
      );
      const generatedFile = 'status-go/generated/api.gen.go';
      expect(existsSync(join(workspace, generatedFile))).toBe(false);
      expect(existsSync(join(workspace, 'shared-go/generated'))).toBe(false);
      const build = await runNx([
        'run',
        'entry-app:build',
        '--output-style=static',
      ]);
      expect(build.all).toContain('status-contract:bundle');
      expect(build.all).toContain('shared-go:codegen');
      expect(existsSync(join(workspace, 'dist/entry-app'))).toBe(true);

      const initial = readFileSync(join(workspace, generatedFile), 'utf8');
      expect(initial).toContain('"example.com/entry/shared-go/generated"');
      expect(initial).toContain('type TraceAlias = LocalTrace');
      expect(initial).not.toContain('"example.com/entry/status-go/generated"');
      expect(initial).toMatch(/JSON200\s+\*string/);
      await git('add', '--', generatedFile);
      const driftCheck = [
        'run',
        'status-go:check-generated',
        '--output-style=static',
      ];
      await runNx(driftCheck);

      const generation = ['run', 'status-go:codegen', '--output-style=static'];
      const cached = await runNx(generation);
      expect(cached.all).toMatch(/status-go:codegen\s+\[local cache\]/);
      write('status-contract/status.yaml', statusDocument('integer'));
      const drift = await runNx(driftCheck, 1);
      expect(drift.all).toContain('Modified: "api.gen.go"');
      expect(readFileSync(join(workspace, generatedFile), 'utf8')).toBe(
        initial,
      );

      const regenerated = await runNx(generation);
      expect(regenerated.all).not.toMatch(
        /status-go:codegen\s+\[local cache\]/,
      );
      const updated = readFileSync(join(workspace, generatedFile), 'utf8');
      expect(updated).toMatch(/JSON200\s+\*int/);
      await runNx(driftCheck);

      const configPath = 'status-go/oapi-codegen.yaml';
      const config = readFileSync(join(workspace, configPath), 'utf8');
      write(
        configPath,
        config.replace(
          '  ../shared-contract/openapi.yaml: example.com/entry/shared-go/generated\n',
          '',
        ),
      );
      const unmapped = await runNx(generation, 1);
      expect(unmapped.all).toContain(
        'status-contract/status.yaml: reference "../shared-contract/openapi.yaml#/components/schemas/Problem"',
      );
      expect(unmapped.all).toContain(
        'Add the key "../shared-contract/openapi.yaml"',
      );
      expect(readFileSync(join(workspace, generatedFile), 'utf8')).toBe(
        updated,
      );
    } finally {
      workspace = originalWorkspace;
      nx = originalNx;
    }
  },
  timeout,
);
