import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const nxVersion = process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0';
const core = '@hao-nx-toolkit/openapi';
const adapter = '@hao-nx-toolkit/openapi-go';
const auth = 'contracts/openapi/auth-api';
const generated = 'libs/generated/go';
const server = 'auth-server';
const client = 'auth-client';
const moduleName = 'example.com/openapi-fixture';
const serverImport = `${moduleName}/${generated}/${server}/generated`;
const clientImport = `${moduleName}/${generated}/${client}/generated`;
const timeout = 240_000;
let temporary: string;
let workspace: string;
let environment: NodeJS.ProcessEnv;
let nxEntry: string;
let fixtureTool: string;

async function command(program: string, args: string[], cwd = workspace) {
  try {
    return await execute(program, args, {
      cwd,
      env: environment,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    const failure = error as Error & { stdout?: string; stderr?: string };
    throw new Error(
      `${program} ${args.join(' ')} failed in ${cwd}\n${failure.stdout ?? ''}${failure.stderr ?? ''}`,
      { cause: error },
    );
  }
}

async function nx(...args: string[]) {
  return (await command(process.execPath, [nxEntry, ...args])).stdout;
}
async function git(...args: string[]) {
  return (await command('git', args)).stdout.trim();
}

function write(path: string, content: string) {
  const absolute = join(workspace, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
}

function json(path: string, value: unknown) {
  write(path, JSON.stringify(value, null, 2) + '\n');
}

function copyFixture(name: string, destination = name) {
  const output = join(workspace, destination);
  mkdirSync(dirname(output), { recursive: true });
  copyFileSync(
    fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)),
    output,
  );
}

async function install(frozen: boolean) {
  await command('pnpm', [
    'install',
    frozen ? '--frozen-lockfile' : '--no-frozen-lockfile',
    '--strict-peer-dependencies',
    '--store-dir',
    join(temporary, 'store'),
  ]);
  const manifestPath = createRequire(join(workspace, 'package.json')).resolve(
    'nx/package.json',
  );
  expect(manifestPath).toContain(join(workspace, 'node_modules'));
  const { version, bin } = JSON.parse(readFileSync(manifestPath, 'utf8'));
  expect(version).toBe(nxVersion);
  nxEntry = join(dirname(manifestPath), bin.nx);
}

async function saveFixture(message: string) {
  await git('add', '--all');
  await git(
    '-c',
    'user.name=OpenAPI integration',
    '-c',
    'user.email=fixture@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    message,
  );
  return git('rev-parse', 'HEAD');
}

function consumer(
  name: string,
  target: string,
  importPath: string,
  useSymbol: string,
) {
  json(`apps/${name}/project.json`, {
    name,
    targets: {
      build: {
        executor: 'nx:run-commands',
        cache: true,
        outputs: [`{workspaceRoot}/dist/${name}`],
        options: { command: `go build -o dist/${name} ./apps/${name}` },
      },
      test: {
        executor: 'nx:run-commands',
        cache: true,
        options: { command: `go test ./apps/${name}` },
      },
    },
  });
  write(
    `apps/${name}/main.go`,
    `package main\n\nimport api "${importPath}"\n\nvar _ = api.${useSymbol}\n\nfunc main() {}\n`,
  );
  // Include a real Go test so a command that merely compiles the package cannot pass for a test run.
  write(
    `apps/${name}/main_test.go`,
    `package main\n\nimport "testing"\n\nfunc Test${target}(t *testing.T) { main() }\n`,
  );
}

beforeAll(async () => {
  if (
    !/^(?:23|24)\.\d+\.\d+$/.test(nxVersion) ||
    (nxVersion.startsWith('23.') && Number(nxVersion.split('.')[1]) < 2)
  ) {
    throw new Error(
      `TOOLKIT_E2E_NX_VERSION must be an exact supported Nx version. Received ${nxVersion}.`,
    );
  }
  console.info(
    `Installed-package compatibility: OpenAPI integration with Nx ${nxVersion}`,
  );
  temporary = mkdtempSync(join(tmpdir(), 'openapi-integration-'));
  workspace = join(temporary, 'source');
  mkdirSync(workspace);
  const npmrc = join(temporary, 'npmrc');
  writeFileSync(npmrc, 'registry=https://registry.npmjs.org/\n');
  environment = { ...process.env };
  for (const key of Object.keys(environment)) {
    if (key.startsWith('NX_') || key === 'NODE_PATH') delete environment[key];
  }
  Object.assign(environment, {
    npm_config_userconfig: npmrc,
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    NX_NO_CLOUD: 'true',
    FORCE_COLOR: '0',
    GOENV: 'off',
    GOTOOLCHAIN: 'local',
    GOWORK: 'off',
    GOFLAGS: '-mod=readonly',
  });
  const executable =
    process.platform === 'win32' ? 'oapi-codegen.exe' : 'oapi-codegen';
  const path = environment.PATH ?? environment.Path ?? '';
  const installedTool = path
    .split(delimiter)
    .map((directory) => join(directory, executable))
    .find((candidate) => existsSync(candidate));
  if (!installedTool)
    throw new Error('Install oapi-codegen v2.9.0 and add it to PATH.');
  const toolDir = join(temporary, 'bin');
  mkdirSync(toolDir);
  fixtureTool = join(toolDir, executable);
  copyFileSync(installedTool, fixtureTool);
  environment.PATH = `${toolDir}${delimiter}${path}`;
  const version = await command(fixtureTool, ['-version']);
  expect(version.stdout).toMatch(/^v2\.9\.0\s*$/m);
  for (const name of ['openapi', 'openapi-go']) {
    await command(
      'pnpm',
      ['pack', '--out', join(temporary, `${name}.tgz`)],
      join(repository, 'packages', name),
    );
  }

  json('package.json', {
    name: 'openapi-integration-fixture',
    private: true,
    devDependencies: {
      nx: nxVersion,
      '@redocly/cli': '2.97.0',
      [core]: 'file:../openapi.tgz',
      [adapter]: 'file:../openapi-go.tgz',
    },
  });
  write('pnpm-workspace.yaml', 'packages: []\nallowBuilds:\n  nx: true\n');
  write('.gitignore', '/node_modules/\n/.nx/\n/dist/\n/compiled specs/\n');
  json('nx.json', {
    analytics: false,
    neverConnectToCloud: true,
    plugins: [
      {
        plugin: adapter,
        options: {
          codegenTargetName: 'generate-go',
          checkGeneratedTargetName: 'verify-go',
        },
      },
      {
        plugin: core,
        options: {
          lintTargetName: 'verify-api',
          bundleTargetName: 'assemble',
          breakingTargetName: 'compare-api',
          bundleDirectory: 'compiled specs',
        },
      },
    ],
  });
  await install(false);
  await git('init', '-q');
  await nx(
    'generate',
    `${core}:init`,
    '--governance',
    '--skipInstall',
    '--no-interactive',
  );
  await nx(
    'generate',
    `${core}:contract`,
    '--name=auth-api',
    '--layout=single',
    '--no-interactive',
  );
  copyFixture('auth-api.yaml', `${auth}/openapi.yaml`);
  copyFixture('token-request.yaml', 'shared/token-request.yaml');
  copyFixture('go.mod');
  copyFixture('go.sum');
  json('shared/project.json', { name: 'shared', projectType: 'library' });
  const authProject = JSON.parse(
    readFileSync(join(workspace, auth, 'project.json'), 'utf8'),
  );
  json(`${auth}/project.json`, {
    ...authProject,
    implicitDependencies: ['shared'],
  });
  const audit = 'contracts/openapi/audit-api';
  copyFixture('auth-api.yaml', `${audit}/openapi.yaml`);
  copyFileSync(
    join(workspace, auth, 'redocly.yaml'),
    join(workspace, audit, 'redocly.yaml'),
  );
  json(`${audit}/project.json`, {
    ...authProject,
    name: 'audit-api',
    implicitDependencies: ['shared'],
  });
  consumer('auth-service', 'Auth', serverImport, 'Handler');
  consumer('sidecar', 'Sidecar', clientImport, 'NewClient');
  json('apps/unrelated/project.json', {
    name: 'unrelated',
    projectType: 'application',
  });

  await nx(
    'generate',
    `${adapter}:server`,
    '--contract=auth-api',
    `--name=${server}`,
    '--consumer=auth-service',
    '--generatedMode=ephemeral',
    '--no-interactive',
  );
  await nx(
    'generate',
    `${adapter}:client`,
    '--contract=auth-api',
    `--name=${client}`,
    '--consumer=sidecar',
    '--generatedMode=ephemeral',
    '--no-interactive',
  );
  await saveFixture('Set up OpenAPI integration fixture');
  const clone = join(temporary, 'checkout');
  await command(
    'git',
    ['clone', '--local', '--no-hardlinks', workspace, clone],
    temporary,
  );
  workspace = clone;
  await install(true);
}, timeout);

afterAll(() => {
  if (temporary) rmSync(temporary, { recursive: true, force: true });
});

it(
  'builds an ephemeral Strict Server from an empty checkout with only its required tasks',
  async () => {
    const serverFile = `${generated}/${server}/generated/server.gen.go`;
    const clientFile = `${generated}/${client}/generated/client.gen.go`;
    expect(existsSync(join(workspace, serverFile))).toBe(false);
    expect(existsSync(join(workspace, clientFile))).toBe(false);

    const build = await nx('build', 'auth-service', '--output-style=static');
    expect(build.match(/^> nx run \S+/gm)).toEqual([
      '> nx run auth-api:verify-api',
      '> nx run auth-api:assemble',
      '> nx run auth-server:generate-go',
      '> nx run auth-service:build',
    ]);
    expect(existsSync(join(workspace, serverFile))).toBe(true);
    expect(existsSync(join(workspace, clientFile))).toBe(false);
    expect(
      existsSync(join(workspace, 'compiled specs/auth-api/openapi.yaml')),
    ).toBe(true);
    expect(await git('status', '--porcelain')).toBe('');
  },
  timeout,
);

function outputHashes(project: string) {
  const root = join(workspace, generated, project, 'generated');
  const files = readdirSync(root, { recursive: true, withFileTypes: true });
  return Object.fromEntries(
    files
      .filter((file) => file.isFile())
      .map((file) => {
        const filePath = join(file.parentPath, file.name);
        return [
          filePath.slice(root.length + 1),
          createHash('sha256').update(readFileSync(filePath)).digest('hex'),
        ];
      }),
  );
}

function taskLine(output: string, task: string) {
  const prefix = `> nx run ${task}`;
  const matches = output
    .split(/\r?\n/)
    .filter((line) => line === prefix || line.startsWith(`${prefix} `));
  expect(matches, output).toHaveLength(1);
  return matches[0];
}

async function generateBoth() {
  return nx(
    'run-many',
    '-t',
    'generate-go',
    '-p',
    server,
    client,
    '--output-style=static',
  );
}

it(
  'reuses codegen output, restores the complete generated directories, and invalidates on changed tool bytes',
  async () => {
    const first = await generateBoth();
    expect(taskLine(first, 'auth-api:assemble')).toBeTruthy();
    expect(taskLine(first, `${client}:generate-go`)).toBe(
      `> nx run ${client}:generate-go`,
    );
    const projects = [server, client];
    const output = projects.map(outputHashes);
    expect(Object.keys(output[0])).toEqual(['server.gen.go']);
    expect(Object.keys(output[1])).toEqual(['client.gen.go']);

    const repeat = await generateBoth();
    for (const project of projects) {
      expect(taskLine(repeat, `${project}:generate-go`)).toMatch(
        /\[(?:existing outputs match the cache|local cache)/,
      );
      rmSync(join(workspace, generated, project, 'generated'), {
        recursive: true,
      });
    }
    const restored = await generateBoth();
    for (const project of projects) {
      expect(taskLine(restored, `${project}:generate-go`)).toContain(
        '[local cache]',
      );
    }
    expect(projects.map(outputHashes)).toEqual(output);

    // A distributor can replace the binary without changing its reported version.
    // Change the copied tool outside the checkout, which preserves Nx source hashes.
    appendFileSync(fixtureTool, '\n');
    expect((await command(fixtureTool, ['-version'])).stdout).toMatch(
      /^v2\.9\.0\s*$/m,
    );
    const changed = await generateBoth();
    expect(taskLine(changed, 'auth-api:assemble')).toContain('cache');
    for (const project of projects) {
      expect(taskLine(changed, `${project}:generate-go`)).toBe(
        `> nx run ${project}:generate-go`,
      );
    }
    expect(projects.map(outputHashes)).toEqual(output);
  },
  timeout,
);

async function affectedProjects(path: string) {
  const projects: string[] = JSON.parse(
    await nx('show', 'projects', '--affected', '--json', `--files=${path}`),
  );
  return projects.sort();
}

it(
  'selects both consumers from a shared schema change and runs the renamed prerequisites',
  async () => {
    const path = 'shared/token-request.yaml';
    const schema = readFileSync(join(workspace, path), 'utf8');
    const previous = readFileSync(
      join(workspace, auth, 'openapi.yaml'),
      'utf8',
    );
    try {
      write(path, schema + '  region:\n    type: string\n');
      expect(await affectedProjects(path)).toEqual(
        [
          'audit-api',
          'auth-api',
          client,
          server,
          'auth-service',
          'shared',
          'sidecar',
        ].sort(),
      );
      expect(readFileSync(join(workspace, auth, 'openapi.yaml'), 'utf8')).toBe(
        previous,
      );

      const graphFile = '.nx/affected-task-graph.json';
      await nx(
        'affected',
        '-t',
        'build',
        `--files=${path}`,
        `--graph=${graphFile}`,
      );
      const { tasks: taskGraph } = JSON.parse(
        readFileSync(join(workspace, graphFile), 'utf8'),
      );
      const dependencies = Object.fromEntries(
        Object.entries(
          taskGraph.dependencies as Record<string, (string | { id: string })[]>,
        ).map(([task, prerequisites]) => [
          task,
          prerequisites.map((edge) =>
            typeof edge === 'string' ? edge : edge.id,
          ),
        ]),
      );
      expect(dependencies).toEqual({
        'auth-api:assemble': ['auth-api:verify-api'],
        'auth-api:verify-api': [],
        'auth-server:generate-go': ['auth-api:assemble'],
        'auth-client:generate-go': ['auth-api:assemble'],
        'auth-service:build': ['auth-server:generate-go'],
        'sidecar:build': ['auth-client:generate-go'],
      });

      const build = await nx(
        'affected',
        '-t',
        'build',
        `--files=${path}`,
        '--output-style=static',
      );
      for (const task of ['auth-service:build', 'sidecar:build']) {
        expect(taskLine(build, task)).toBe(`> nx run ${task}`);
      }
      for (const [project, role] of [
        [server, 'server'],
        [client, 'client'],
      ]) {
        const code = readFileSync(
          join(workspace, generated, project, 'generated', `${role}.gen.go`),
          'utf8',
        );
        expect(code).toMatch(/Region\s+\*string/);
      }
    } finally {
      write(path, schema);
    }
  },
  timeout,
);

it(
  'selects the Client and Sidecar when the Client config alone is edited',
  async () => {
    const path = `${generated}/${client}/oapi-codegen.yaml`;
    const configuration = readFileSync(join(workspace, path), 'utf8');
    await nx('build', 'auth-service', '--output-style=static');
    try {
      write(
        path,
        configuration + 'output-options:\n  response-type-suffix: ApiResult\n',
      );
      expect(await affectedProjects(path)).toEqual([client, 'sidecar']);
      const build = await nx(
        'affected',
        '-t',
        'build',
        `--files=${path}`,
        '--output-style=static',
      );
      expect(taskLine(build, `${client}:generate-go`)).toBe(
        `> nx run ${client}:generate-go`,
      );
      expect(taskLine(build, 'sidecar:build')).toBe('> nx run sidecar:build');
      // The task-level selection in Nx 24 may include cached prerequisites from
      // the other consumer. Project selection and actual execution are separate checks.
      for (const task of [`${server}:generate-go`, 'auth-service:build']) {
        expect(build.split(/\r?\n/)).not.toContain(`> nx run ${task}`);
      }
      const output = readFileSync(
        join(workspace, generated, client, 'generated/client.gen.go'),
        'utf8',
      );
      expect(output).toContain('type ExchangeApiResult struct');
    } finally {
      write(path, configuration);
    }
  },
  timeout,
);

it(
  'round-trips HTTP between the generated Client and Strict Server',
  async () => {
    const generation = await generateBoth();
    expect(taskLine(generation, 'auth-api:assemble')).toBeTruthy();
    const serverCode = readFileSync(
      join(workspace, generated, server, 'generated/server.gen.go'),
      'utf8',
    );
    const clientCode = readFileSync(
      join(workspace, generated, client, 'generated/client.gen.go'),
      'utf8',
    );
    expect(serverCode).toContain('type StrictServerInterface interface');
    expect(serverCode).not.toContain('func NewClient');
    expect(clientCode).toContain('func NewClientWithResponses');
    expect(clientCode).not.toContain('type StrictServerInterface');
    const sidecar = await nx('test', 'sidecar', '--output-style=static');
    expect(taskLine(sidecar, `${client}:generate-go`)).toBeTruthy();
    expect(taskLine(sidecar, 'sidecar:test')).toBeTruthy();

    copyFixture('roundtrip_test.go', 'roundtrip_test.go');
    const { stdout } = await command('go', ['test', '-count=1', '-v', '.']);
    expect(stdout).toMatch(
      /^\s*--- PASS: TestGeneratedHTTPRoundTrip\/decodes_success /m,
    );
    expect(stdout).toMatch(
      /^\s*--- PASS: TestGeneratedHTTPRoundTrip\/returns_handler_error /m,
    );
  },
  timeout,
);

it(
  'reports removal even after the generated projects and Consumer connections are removed',
  async () => {
    const target = 'openapi-governance:check-deletions';
    const baseline = await git('rev-parse', 'HEAD');
    const check = () =>
      nx('run', target, `--against=${baseline}`, '--output-style=static');
    expect(await check()).toContain('are accounted for');

    for (const path of [
      auth,
      `${generated}/${server}`,
      `${generated}/${client}`,
    ]) {
      rmSync(join(workspace, path), { recursive: true });
    }
    for (const name of ['auth-service', 'sidecar']) {
      json(`apps/${name}/project.json`, { name, projectType: 'application' });
    }
    const projects: string[] = JSON.parse(
      await nx('show', 'projects', '--json'),
    );
    expect(projects).toEqual(
      expect.arrayContaining(['audit-api', 'auth-service', 'sidecar']),
    );
    for (const removed of ['auth-api', server, client]) {
      expect(projects).not.toContain(removed);
    }

    await expect(check()).rejects.toThrow(
      /removed or no longer managed.*"auth-api"/,
    );
  },
  timeout,
);
