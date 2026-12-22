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
const shipping = 'contracts/openapi/shipping-api';
const generated = 'libs/generated/go';
const server = 'shipping-server';
const client = 'shipping-client';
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
function useFixtureWorkspace(root: string) {
  workspace = root;
  environment.NX_CACHE_DIRECTORY = join(root, '.nx', 'cache');
  environment.NX_WORKSPACE_DATA_DIRECTORY = join(root, '.nx', 'workspace-data');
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
  const source = join(temporary, 'source');
  mkdirSync(source);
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
    // Keep the nested task lines and cache markers identical on GitHub Actions.
    NX_SKIP_LOG_GROUPING: 'true',
    FORCE_COLOR: '0',
    GOENV: 'off',
    GOTOOLCHAIN: 'local',
    GOWORK: 'off',
    GOFLAGS: '-mod=readonly',
  });
  useFixtureWorkspace(source);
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
    '--name=shipping-api',
    '--layout=single',
    '--no-interactive',
  );
  copyFixture('shipping-api.yaml', `${shipping}/openapi.yaml`);
  copyFixture('quote-request.yaml', 'shared/quote-request.yaml');
  copyFixture('go.mod');
  copyFixture('go.sum');
  json('shared/project.json', { name: 'shared', projectType: 'library' });
  const shippingProject = JSON.parse(
    readFileSync(join(workspace, shipping, 'project.json'), 'utf8'),
  );
  json(`${shipping}/project.json`, {
    ...shippingProject,
    implicitDependencies: ['shared'],
  });
  const audit = 'contracts/openapi/audit-api';
  copyFixture('shipping-api.yaml', `${audit}/openapi.yaml`);
  copyFileSync(
    join(workspace, shipping, 'redocly.yaml'),
    join(workspace, audit, 'redocly.yaml'),
  );
  json(`${audit}/project.json`, {
    ...shippingProject,
    name: 'audit-api',
    implicitDependencies: ['shared'],
  });
  consumer('shipping-service', 'Shipping', serverImport, 'Handler');
  consumer('storefront', 'Storefront', clientImport, 'NewClient');
  json('apps/unrelated/project.json', {
    name: 'unrelated',
    projectType: 'application',
  });

  await nx(
    'generate',
    `${adapter}:server`,
    '--contract=shipping-api',
    `--name=${server}`,
    '--consumer=shipping-service',
    '--generatedMode=ephemeral',
    '--no-interactive',
  );
  await nx(
    'generate',
    `${adapter}:client`,
    '--contract=shipping-api',
    `--name=${client}`,
    '--consumer=storefront',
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
  useFixtureWorkspace(clone);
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

    const build = await nx(
      'build',
      'shipping-service',
      '--output-style=static',
    );
    expect(build.match(/^> nx run .+$/gm)).toEqual([
      '> nx run shipping-api:verify-api',
      '> nx run shipping-api:assemble',
      '> nx run shipping-server:generate-go',
      '> nx run shipping-service:build',
    ]);
    expect(existsSync(join(workspace, serverFile))).toBe(true);
    expect(existsSync(join(workspace, clientFile))).toBe(false);
    expect(
      existsSync(join(workspace, 'compiled specs/shipping-api/openapi.yaml')),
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
    expect(taskLine(first, 'shipping-api:assemble')).toBeTruthy();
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
    expect(taskLine(changed, 'shipping-api:assemble')).toContain('cache');
    for (const project of projects) {
      expect(taskLine(changed, `${project}:generate-go`)).toBe(
        `> nx run ${project}:generate-go`,
      );
    }
    expect(projects.map(outputHashes)).toEqual(output);
  },
  timeout,
);

it(
  'rechecks a changed Redocly rule and keeps the identical Go generation cached',
  async () => {
    const config = `${shipping}/redocly.yaml`;
    const rule = `${shipping}/cache-test-rule.mjs`;
    const original = readFileSync(join(workspace, config), 'utf8');
    function writeRule(message: string) {
      write(
        rule,
        `export default () => ({
  id: 'fixture',
  rules: {
    oas3: {
      'quote-warning': () => ({
        Operation(operation, { report, location }) {
          if (operation.operationId === 'quote') {
            report({ message: ${JSON.stringify(message)}, location });
          }
        },
      }),
    },
  },
});\n`,
      );
    }
    try {
      write(
        config,
        'extends: [recommended]\nplugins: [./cache-test-rule.mjs]\nrules:\n  fixture/quote-warning: warn\n',
      );
      writeRule('Original quote warning');
      expect(await generateBoth()).toContain('Original quote warning');
      const repeat = await generateBoth();
      for (const task of [
        'shipping-api:verify-api',
        'shipping-api:assemble',
        `${server}:generate-go`,
        `${client}:generate-go`,
      ]) {
        expect(taskLine(repeat, task)).toContain('cache');
      }
      const bundlePath = join(
        workspace,
        'compiled specs/shipping-api/openapi.yaml',
      );
      const bundle = readFileSync(bundlePath);
      writeRule('Updated quote warning');
      const changed = await generateBoth();
      expect(changed).toContain('Updated quote warning');
      expect(changed).not.toContain('Original quote warning');
      for (const task of ['shipping-api:verify-api', 'shipping-api:assemble']) {
        expect(taskLine(changed, task)).toBe(`> nx run ${task}`);
      }
      expect(readFileSync(bundlePath)).toEqual(bundle);
      for (const project of [server, client]) {
        expect(taskLine(changed, `${project}:generate-go`)).toContain('cache');
      }
    } finally {
      write(config, original);
      rmSync(join(workspace, rule), { force: true });
    }
  },
  timeout,
);

it(
  'regenerates both Go packages after installing a new adapter version',
  async () => {
    const manifestPath = join(workspace, 'package.json');
    const lockfilePath = join(workspace, 'pnpm-lock.yaml');
    const manifest = readFileSync(manifestPath, 'utf8');
    const lockfile = readFileSync(lockfilePath, 'utf8');
    const adapterManifest = join(
      workspace,
      'node_modules',
      adapter,
      'package.json',
    );
    const installedVersion = () =>
      JSON.parse(readFileSync(adapterManifest, 'utf8')).version;
    const originalVersion = installedVersion();
    const nextVersion = '0.0.0-cache-fixture';
    expect(originalVersion).not.toBe(nextVersion);
    const unpacked = join(temporary, 'adapter-repack');
    mkdirSync(unpacked);
    await command('tar', ['-xzf', join(temporary, 'openapi-go.tgz')], unpacked);
    const packageManifest = join(unpacked, 'package/package.json');
    const packageContents = JSON.parse(readFileSync(packageManifest, 'utf8'));
    expect(packageContents.version).toBe(originalVersion);
    writeFileSync(
      packageManifest,
      JSON.stringify({ ...packageContents, version: nextVersion }, null, 2) +
        '\n',
    );
    const replacement = 'openapi-go-version-change.tgz';
    await command(
      'tar',
      ['-czf', join(temporary, replacement), 'package'],
      unpacked,
    );

    await generateBoth();
    const repeat = await generateBoth();
    for (const project of [server, client]) {
      expect(taskLine(repeat, `${project}:generate-go`)).toContain('cache');
    }
    const bundlePath = join(
      workspace,
      'compiled specs/shipping-api/openapi.yaml',
    );
    const bundle = readFileSync(bundlePath);
    const output = [server, client].map(outputHashes);
    const root = JSON.parse(manifest);
    try {
      json('package.json', {
        ...root,
        devDependencies: {
          ...root.devDependencies,
          [adapter]: `file:../${replacement}`,
        },
      });
      await install(false);
      expect(installedVersion()).toBe(nextVersion);
      const changed = await generateBoth();
      for (const project of [server, client]) {
        const task = `${project}:generate-go`;
        expect(taskLine(changed, task)).toBe(`> nx run ${task}`);
      }
      expect(readFileSync(bundlePath)).toEqual(bundle);
      expect([server, client].map(outputHashes)).toEqual(output);
    } finally {
      write('package.json', manifest);
      write('pnpm-lock.yaml', lockfile);
      await install(true);
    }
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
    const path = 'shared/quote-request.yaml';
    const schema = readFileSync(join(workspace, path), 'utf8');
    const previous = readFileSync(
      join(workspace, shipping, 'openapi.yaml'),
      'utf8',
    );
    try {
      write(path, schema + '  region:\n    type: string\n');
      expect(await affectedProjects(path)).toEqual(
        [
          'audit-api',
          'shipping-api',
          client,
          server,
          'shipping-service',
          'shared',
          'storefront',
        ].sort(),
      );
      expect(
        readFileSync(join(workspace, shipping, 'openapi.yaml'), 'utf8'),
      ).toBe(previous);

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
        'shipping-api:assemble': ['shipping-api:verify-api'],
        'shipping-api:verify-api': [],
        'shipping-server:generate-go': ['shipping-api:assemble'],
        'shipping-client:generate-go': ['shipping-api:assemble'],
        'shipping-service:build': ['shipping-server:generate-go'],
        'storefront:build': ['shipping-client:generate-go'],
      });

      const build = await nx(
        'affected',
        '-t',
        'build',
        `--files=${path}`,
        '--output-style=static',
      );
      for (const task of ['shipping-service:build', 'storefront:build']) {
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
  'selects both generated projects and their consumers when a shared template changes',
  async () => {
    const owner = 'go-templates';
    const ownerRoot = `${generated}/${owner}`;
    const filename = 'types [shared].tmpl';
    const path = `${ownerRoot}/${filename}`;
    const roles = [
      [server, 'server.gen.go'],
      [client, 'client.gen.go'],
    ] as const;
    const configurations = new Map<string, string>();
    const template = (comment: string) =>
      `{{range .Types}}
// ${comment}
{{.DocComment}}
type {{.TypeName}} {{if .IsAlias}}={{end}} {{.Schema.TypeDecl}}
{{end}}\n`;
    try {
      json(`${ownerRoot}/project.json`, {
        name: owner,
        projectType: 'library',
      });
      write(path, template('Original shared template'));
      for (const [project] of roles) {
        const root = `${generated}/${project}`;
        for (const name of ['project.json', 'oapi-codegen.yaml']) {
          const file = `${root}/${name}`;
          const original = readFileSync(join(workspace, file), 'utf8');
          configurations.set(file, original);
          if (name === 'project.json') {
            json(file, {
              ...JSON.parse(original),
              implicitDependencies: [owner],
            });
          } else {
            write(
              file,
              original +
                `\noutput-options:\n  user-templates:\n    typedef.tmpl: '../${owner}/${filename}'\n`,
            );
          }
        }
      }

      await generateBoth();
      const repeat = await generateBoth();
      for (const [project, file] of roles) {
        expect(taskLine(repeat, `${project}:generate-go`)).toContain('cache');
        expect(
          readFileSync(
            join(workspace, generated, project, 'generated', file),
            'utf8',
          ),
        ).toContain('// Original shared template');
      }

      write(path, template('Updated shared template'));
      expect(await affectedProjects(path)).toEqual(
        [owner, server, client, 'shipping-service', 'storefront'].sort(),
      );
      const changed = await generateBoth();
      expect(taskLine(changed, 'shipping-api:assemble')).toContain('cache');
      for (const [project, file] of roles) {
        const task = `${project}:generate-go`;
        expect(taskLine(changed, task)).toBe(`> nx run ${task}`);
        const content = readFileSync(
          join(workspace, generated, project, 'generated', file),
          'utf8',
        );
        expect(content).toContain('// Updated shared template');
        expect(content).not.toContain('// Original shared template');
      }
    } finally {
      for (const [file, contents] of configurations) write(file, contents);
      rmSync(join(workspace, ownerRoot), { recursive: true, force: true });
    }
  },
  timeout,
);

it(
  'changes the registered Go task hash when the native configuration bytes change',
  async () => {
    const clientRoot = `${generated}/${client}`;
    const path = `${clientRoot}/oapi-codegen.yaml`;
    const configuration = readFileSync(join(workspace, path), 'utf8');

    // Exercise the installed Nx CustomHasher contract with a fixed base hash
    // to represent Nx returning an unchanged snapshot of the same inputs.
    async function hash() {
      const result = await command(process.execPath, [
        '-e',
        `const { dirname, resolve } = require('node:path');
        const manifestPath = require.resolve(${JSON.stringify(adapter + '/package.json')});
        const root = dirname(manifestPath);
        const { executors } = require(resolve(root, require(manifestPath).executors));
        const hasher = require(resolve(root, executors.codegen.hasher)).default;
        const task = { id: 'shipping-client:generate-go', target: { project: 'shipping-client', target: 'generate-go' } };
        const context = {
          projectGraph: { nodes: { 'shipping-client': { data: { root: process.argv[1] } } } },
          taskGraph: {},
          hasher: { hashTask: async () => ({ value: 'fixed-base-hash' }) }
        };
        hasher(task, context).then(({value}) => process.stdout.write(value), (error) => {
          console.error(error);
          process.exitCode = 1;
        });`,
        clientRoot,
      ]);
      return result.stdout;
    }

    try {
      const original = await hash();
      expect(await hash()).toBe(original);

      write(
        path,
        configuration +
          'output-options:\\n  response-type-suffix: HashCheck\\n',
      );
      expect(await hash()).not.toBe(original);
    } finally {
      write(path, configuration);
    }
  },
  timeout,
);

it(
  'selects the Client and Storefront when the Client config alone is edited',
  async () => {
    const path = `${generated}/${client}/oapi-codegen.yaml`;
    const configuration = readFileSync(join(workspace, path), 'utf8');
    const output = join(
      workspace,
      generated,
      client,
      'generated/client.gen.go',
    );
    await nx('build', 'shipping-service', '--output-style=static');
    await nx('build', 'storefront', '--output-style=static');
    expect(readFileSync(output, 'utf8')).toContain('type QuoteResponse struct');
    try {
      write(
        path,
        configuration + 'output-options:\n  response-type-suffix: ApiResult\n',
      );
      expect(await affectedProjects(path)).toEqual([client, 'storefront']);
      const build = await nx(
        'affected',
        '-t',
        'build',
        `--files=${path}`,
        '--output-style=static',
      );
      const contents = readFileSync(output, 'utf8');
      expect(contents, build).toContain('type QuoteApiResult struct');
      expect(contents, build).not.toContain('type QuoteResponse struct');
      expect(taskLine(build, `${client}:generate-go`), build).toBe(
        `> nx run ${client}:generate-go`,
      );
      expect(taskLine(build, 'storefront:build'), build).toBe(
        '> nx run storefront:build',
      );
      // The task-level selection in Nx 24 may include cached prerequisites from
      // the other consumer. Project selection and actual execution are separate checks.
      for (const task of [`${server}:generate-go`, 'shipping-service:build']) {
        expect(build.split(/\r?\n/)).not.toContain(`> nx run ${task}`);
      }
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
    expect(taskLine(generation, 'shipping-api:assemble')).toBeTruthy();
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
    const storefront = await nx('test', 'storefront', '--output-style=static');
    expect(taskLine(storefront, `${client}:generate-go`)).toBeTruthy();
    expect(taskLine(storefront, 'storefront:test')).toBeTruthy();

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
  'reconnects an existing build when the codegen target and ignored output are renamed',
  async () => {
    const consumerName = 'shipping-service';
    const projectPath = `apps/${consumerName}/project.json`;
    const serverRoot = `${generated}/${server}`;
    const toolConfig = `${serverRoot}/oapi-codegen.yaml`;
    const schemaPath = 'shared/quote-request.yaml';
    const files = ['nx.json', projectPath, toolConfig, schemaPath];
    const originals = Object.fromEntries(
      files.map((path) => [path, readFileSync(join(workspace, path), 'utf8')]),
    );
    const directory = `${serverRoot}/generated`;
    const output = `${directory}/shipping [v2].go`;
    const outputGlob = `${directory}/shipping [[]v2[]].go`;
    const buildTask = `${consumerName}:build`;
    const newTarget = 'generate-renamed';
    const build = () => nx('build', consumerName, '--output-style=static');
    const connect = () =>
      nx(
        'generate',
        `${adapter}:connect`,
        `--consumer=${consumerName}`,
        `--generated=${server}`,
        '--no-interactive',
      );
    function setCodegenTarget(target: string) {
      const config = JSON.parse(originals['nx.json']);
      config.plugins.find(
        ({ plugin }: { plugin: string }) => plugin === adapter,
      ).options.codegenTargetName = target;
      json('nx.json', config);
    }

    try {
      const project = JSON.parse(originals[projectPath]);
      project.targets.prepare = { command: 'go version' };
      project.targets.build.dependsOn.unshift('prepare');
      project.targets.build.inputs.unshift('{projectRoot}/main.go');
      json(projectPath, project);

      setCodegenTarget('codegen');
      await connect();
      expect(taskLine(await build(), `${server}:codegen`)).toBeTruthy();
      setCodegenTarget(newTarget);
      write(
        toolConfig,
        originals[toolConfig].replace(
          'output: generated/server.gen.go',
          'output: generated/shipping [v2].go',
        ),
      );
      await connect();
      const { targets } = JSON.parse(
        await nx('show', 'project', consumerName, '--json'),
      );
      for (const name of ['build', 'test']) {
        const target = targets[name];
        expect(target.dependsOn).toContainEqual({
          projects: [server],
          target: newTarget,
          params: 'ignore',
        });
        expect(target.inputs).toContainEqual({
          dependentTasksOutputFiles: outputGlob,
        });
        expect(JSON.stringify(target)).not.toMatch(/"codegen"|server\.gen\.go/);
      }
      expect(targets.build.dependsOn).toContain('prepare');
      expect(targets.build.inputs).toContain('{projectRoot}/main.go');

      const first = await build();
      expect(taskLine(first, `${server}:${newTarget}`)).toBe(
        `> nx run ${server}:${newTarget}`,
      );
      expect(taskLine(first, buildTask)).toBe(`> nx run ${buildTask}`);
      expect(await git('check-ignore', '--', output)).toBe(output);
      const generatedSource = readFileSync(join(workspace, output), 'utf8');
      expect(generatedSource).toContain('type StrictServerInterface interface');
      expect(existsSync(join(workspace, directory, 'server.gen.go'))).toBe(
        false,
      );

      rmSync(join(workspace, directory), { recursive: true });
      const restored = await build();
      expect(taskLine(restored, `${server}:${newTarget}`)).toContain(
        '[local cache]',
      );
      expect(taskLine(restored, buildTask)).toContain('cache');
      expect(readFileSync(join(workspace, output), 'utf8')).toBe(
        generatedSource,
      );

      write(
        schemaPath,
        originals[schemaPath] + '  carrier:\n    type: string\n',
      );
      const changed = await build();
      expect(taskLine(changed, `${server}:${newTarget}`)).toBe(
        `> nx run ${server}:${newTarget}`,
      );
      expect(taskLine(changed, buildTask)).toBe(`> nx run ${buildTask}`);
      expect(readFileSync(join(workspace, output), 'utf8')).toMatch(
        /Carrier\s+\*string/,
      );
    } finally {
      for (const [file, contents] of Object.entries(originals)) {
        write(file, contents);
      }
      rmSync(join(workspace, directory), { recursive: true, force: true });
    }
  },
  timeout,
);

it(
  'protects both writers after warming the cache for a bundle and a Go project',
  async () => {
    const audit = 'contracts/openapi/audit-api/project.json';
    const auditProject = readFileSync(join(workspace, audit), 'utf8');
    const nxJson = readFileSync(join(workspace, 'nx.json'), 'utf8');
    const goTask = `${client}:generate-go`;
    const bundleTask = 'audit-api:assemble';
    const generatedFile = `${generated}/${client}/generated/client.gen.go`;
    const collision = `${generated}/${client}/generated/openapi.yaml`;
    const auditOutput = 'compiled specs/audit-api/openapi.yaml';
    const run = (task: string) => nx('run', task, '--output-style=static');
    try {
      const config = JSON.parse(nxJson);
      for (const plugin of config.plugins) {
        if (plugin.plugin === core || plugin.plugin === adapter)
          plugin.options.onGraphError = 'report';
      }
      json('nx.json', config);
      await run(goTask);
      await run(bundleTask);
      expect(taskLine(await run(goTask), goTask)).toContain('cache');
      expect(taskLine(await run(bundleTask), bundleTask)).toContain('cache');
      const bundle = readFileSync(join(workspace, auditOutput), 'utf8');
      write(
        generatedFile,
        '// Existing Go output must survive a blocked restore.\n',
      );
      write(collision, 'Existing bundle sentinel.\n');
      const expected = {
        'client.gen.go':
          '// Existing Go output must survive a blocked restore.\n',
        'openapi.yaml': 'Existing bundle sentinel.\n',
      };
      const readGenerated = () =>
        Object.fromEntries(
          Object.keys(outputHashes(client)).map((file) => [
            file,
            readFileSync(join(workspace, dirname(collision), file), 'utf8'),
          ]),
        );
      json(audit, {
        ...JSON.parse(auditProject),
        targets: { assemble: { outputs: [`{workspaceRoot}/${collision}`] } },
      });
      await expect(run(bundleTask)).rejects.toThrow(
        /overlaps.*shipping-client:generate-go/,
      );
      expect(readGenerated()).toEqual(expected);
      await expect(run(goTask)).rejects.toThrow(/overlaps.*audit-api:assemble/);
      expect(readGenerated()).toEqual(expected);
      expect(readFileSync(join(workspace, auditOutput), 'utf8')).toBe(bundle);
      expect(
        taskLine(await run('shipping-api:assemble'), 'shipping-api:assemble'),
      ).toContain('cache');
    } finally {
      write(audit, auditProject);
      write('nx.json', nxJson);
      rmSync(join(workspace, dirname(collision)), {
        recursive: true,
        force: true,
      });
    }
  },
  timeout,
);

it(
  'protects the Go output when a malformed native config suppresses inference',
  async () => {
    const sdk = 'broken-sdk';
    const audit = 'contracts/openapi/audit-api/project.json';
    const output = `${sdk}/generated/openapi.yaml`;
    const sentinel = 'Existing generated output.\n';
    const task = 'audit-api:assemble';
    const run = (...args: string[]) =>
      nx('run', task, '--output-style=static', ...args);
    const auditProject = readFileSync(join(workspace, audit), 'utf8');
    const nxConfig = readFileSync(join(workspace, 'nx.json'), 'utf8');
    try {
      const config = JSON.parse(nxConfig);
      for (const plugin of config.plugins)
        plugin.options.onGraphError = 'report';
      json('nx.json', config);
      json(`${sdk}/project.json`, { name: sdk });
      json(audit, {
        ...JSON.parse(auditProject),
        targets: { assemble: { outputs: [`{workspaceRoot}/${output}`] } },
      });
      await run();
      expect(taskLine(await run(), task)).toContain('cache');
      write(output, sentinel);
      json(`${sdk}/openapi-go.json`, {
        contract: 'shipping-api',
        config: 'oapi-codegen.yaml',
        generatedMode: 'ephemeral',
        outputDirectory: 'generated',
      });
      write(`${sdk}/oapi-codegen.yaml`, 'package: [\n');
      const project = JSON.parse(await nx('show', 'project', sdk, '--json'));
      expect(project.targets?.['generate-go']).toBeUndefined();
      expect(
        project.metadata.contractDiagnostics['openapi-go'][0],
      ).toMatchObject({
        file: `${sdk}/openapi-go.json`,
        code: 'OPENAPI_GO_GRAPH_MANIFEST',
      });
      for (const args of [[], ['--skip-nx-cache']]) {
        await expect(run(...args)).rejects.toThrow(
          /overlaps.*broken-sdk.*generated/,
        );
        expect(readFileSync(join(workspace, output), 'utf8')).toBe(sentinel);
      }
      await expect(
        nx('run', 'shipping-api:assemble', '--output-style=static'),
      ).resolves.toContain('Successfully ran');
    } finally {
      write(audit, auditProject);
      write('nx.json', nxConfig);
      rmSync(join(workspace, sdk), { recursive: true, force: true });
    }
  },
  timeout,
);

it(
  'reports broken sibling references beyond affected selection and blocks an uncertain bundle restore',
  async () => {
    const auditEntry = 'contracts/openapi/audit-api/openapi.yaml';
    const governance = 'openapi-governance/project.json';
    const bundle = 'compiled specs/shipping-api/openapi.yaml';
    const originals = Object.fromEntries(
      [auditEntry, governance, 'nx.json'].map((path) => [
        path,
        readFileSync(join(workspace, path), 'utf8'),
      ]),
    );
    const run = (task: string) => nx('run', task, '--output-style=static');
    try {
      const config = JSON.parse(originals['nx.json']);
      config.plugins.find(
        ({ plugin }: { plugin: string }) => plugin === core,
      ).options.onGraphError = 'report';
      json('nx.json', config);
      const check = JSON.parse(originals[governance]);
      check.targets['check-graph'] = {
        executor: `${core}:check-graph`,
        cache: false,
      };
      json(governance, check);
      await run('shipping-api:assemble');
      expect(
        taskLine(await run('shipping-api:assemble'), 'shipping-api:assemble'),
      ).toContain('cache');
      write(bundle, 'Protected previous bundle.\n');
      json(auditEntry, {
        allOf: [
          { $ref: './missing-carrier.yaml' },
          { $ref: '../../../shared/quote-request.yaml' },
          { $ref: './missing-destination.yaml' },
        ],
      });
      const { graph } = JSON.parse(await nx('graph', '--print'));
      expect(graph.dependencies['audit-api']).toContainEqual(
        expect.objectContaining({ target: 'shared' }),
      );
      const diagnostics =
        graph.nodes['audit-api'].data.metadata.contractDiagnostics.openapi;
      expect(diagnostics).toHaveLength(2);
      for (const missing of [
        'missing-carrier.yaml',
        'missing-destination.yaml',
      ]) {
        expect(diagnostics).toContainEqual({
          plugin: core,
          project: 'audit-api',
          file: auditEntry,
          code: 'OPENAPI_GRAPH_INPUT',
          message: expect.stringContaining(`reference "./${missing}"`),
        });
      }
      expect(
        await affectedProjects('apps/unrelated/project.json'),
      ).not.toContain('audit-api');
      await expect(run('openapi-governance:check-graph')).rejects.toThrow(
        /(?=.*OPENAPI_GRAPH_INPUT.*missing-carrier\.yaml)(?=.*OPENAPI_GRAPH_INPUT.*missing-destination\.yaml)/s,
      );
      expect(
        taskLine(
          await run('shipping-api:verify-api'),
          'shipping-api:verify-api',
        ),
      ).toContain('cache');
      await expect(run('shipping-api:assemble')).rejects.toThrow(
        /missing-carrier\.yaml/,
      );
      expect(readFileSync(join(workspace, bundle), 'utf8')).toBe(
        'Protected previous bundle.\n',
      );
      write(auditEntry, originals[auditEntry]);
      await expect(run('openapi-governance:check-graph')).resolves.toContain(
        'Successfully ran',
      );
    } finally {
      for (const [file, contents] of Object.entries(originals))
        write(file, contents);
      rmSync(join(workspace, bundle), { force: true });
    }
  },
  timeout,
);

it(
  'protects the actual Go output when authored Nx outputs mask it',
  async () => {
    const sdk = 'override-sdk';
    const audit = 'contracts/openapi/audit-api/project.json';
    const output = `${sdk}/generated/openapi.yaml`;
    const task = 'audit-api:assemble';
    const run = (...args: string[]) =>
      nx('run', task, '--output-style=static', ...args);
    const auditProject = readFileSync(join(workspace, audit), 'utf8');
    const nxConfig = readFileSync(join(workspace, 'nx.json'), 'utf8');
    try {
      const config = JSON.parse(nxConfig);
      for (const plugin of config.plugins)
        plugin.options.onGraphError = 'report';
      json('nx.json', config);
      json(`${sdk}/project.json`, { name: sdk });
      json(audit, {
        ...JSON.parse(auditProject),
        targets: { assemble: { outputs: [`{workspaceRoot}/${output}`] } },
      });
      await run();
      expect(taskLine(await run(), task)).toContain('cache');
      const sentinel = 'Existing Go output.\n';
      write(output, sentinel);
      json(`${sdk}/project.json`, {
        name: sdk,
        targets: { 'generate-go': { outputs: ['{projectRoot}/other'] } },
      });
      json(`${sdk}/openapi-go.json`, {
        contract: 'shipping-api',
        config: 'oapi-codegen.yaml',
        generatedMode: 'ephemeral',
        outputDirectory: 'generated',
      });
      write(
        `${sdk}/oapi-codegen.yaml`,
        'package: client\noutput: generated/client.gen.go\n',
      );
      const project = JSON.parse(await nx('show', 'project', sdk, '--json'));
      expect(project.targets['generate-go'].outputs).toEqual([
        '{projectRoot}/other',
      ]);
      expect(project.metadata.contractDiagnostics['openapi-go']).toEqual([
        expect.objectContaining({
          file: `${sdk}/openapi-go.json`,
          code: 'OPENAPI_GO_GRAPH_DEPENDENCY',
        }),
      ]);
      for (const args of [[], ['--skip-nx-cache']]) {
        await expect(run(...args)).rejects.toThrow(
          /OPENAPI_GRAPH_BUNDLE_OUTPUT.*overlaps reserved output "override-sdk\/generated".*"override-sdk\/openapi-go.json"/,
        );
        expect(readFileSync(join(workspace, output), 'utf8')).toBe(sentinel);
      }
      const effectiveOutput = `${sdk}/other/openapi.yaml`;
      write(effectiveOutput, sentinel);
      json(audit, {
        ...JSON.parse(auditProject),
        targets: {
          assemble: { outputs: [`{workspaceRoot}/${effectiveOutput}`] },
        },
      });
      for (const args of [[], ['--skip-nx-cache']]) {
        await expect(run(...args)).rejects.toThrow(
          /OPENAPI_GRAPH_BUNDLE_OUTPUT.*overlaps Nx output "override-sdk\/other".*"override-sdk:generate-go"/,
        );
        expect(readFileSync(join(workspace, effectiveOutput), 'utf8')).toBe(
          sentinel,
        );
      }
      await expect(
        nx('run', 'shipping-api:assemble', '--output-style=static'),
      ).resolves.toContain('Successfully ran');
    } finally {
      write(audit, auditProject);
      write('nx.json', nxConfig);
      rmSync(join(workspace, sdk), { recursive: true, force: true });
    }
  },
  timeout,
);

it(
  'reports invalid peer bundle outputs without losing independent source diagnostics or healthy lint',
  async () => {
    const peer = 'contracts/openapi/audit-api/project.json';
    const peerEntry = 'contracts/openapi/audit-api/openapi.yaml';
    const governance = 'openapi-governance/project.json';
    const output = 'compiled specs/shipping-api/openapi.yaml';
    const originals = Object.fromEntries(
      [peer, peerEntry, governance, 'nx.json'].map((file) => [
        file,
        readFileSync(join(workspace, file), 'utf8'),
      ]),
    );
    const run = (task: string, ...args: string[]) =>
      nx('run', task, '--output-style=static', ...args);
    const bundle = 'shipping-api:assemble';
    const checkTask = 'openapi-governance:check-graph';
    const sentinel = 'Keep the existing shipping bundle.\n';
    try {
      const config = JSON.parse(originals['nx.json']);
      for (const plugin of config.plugins)
        plugin.options.onGraphError = 'report';
      json('nx.json', config);
      const check = JSON.parse(originals[governance]);
      check.targets['check-graph'] = {
        executor: `${core}:check-graph`,
        cache: false,
      };
      json(governance, check);
      await run(bundle);
      expect(taskLine(await run(bundle), bundle)).toContain('cache');

      for (const outputs of [
        [],
        ['{projectRoot}/alternate.yaml', `{workspaceRoot}/${output}`],
      ]) {
        json(peer, {
          ...JSON.parse(originals[peer]),
          targets: { assemble: { outputs } },
        });
        json(peerEntry, { $ref: './missing-peer.yaml' });
        const { graph } = JSON.parse(await nx('graph', '--print'));
        expect(graph.dependencies['audit-api']).toContainEqual(
          expect.objectContaining({ target: 'shared' }),
        );
        expect(
          graph.nodes['audit-api'].data.metadata.contractDiagnostics.openapi,
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              plugin: core,
              project: 'audit-api',
              file: peer,
              code: 'OPENAPI_GRAPH_BUNDLE_OUTPUT',
              message: expect.stringContaining('exactly one bundle file'),
            }),
            expect.objectContaining({
              project: 'audit-api',
              code: 'OPENAPI_GRAPH_INPUT',
              message: expect.stringContaining('missing-peer.yaml'),
            }),
          ]),
        );
        await expect(run('shipping-api:verify-api')).resolves.toContain(
          'Successfully ran',
        );
        await expect(run(checkTask)).rejects.toThrow(
          /OPENAPI_GRAPH_BUNDLE_OUTPUT.*exactly one bundle file/,
        );

        write(peerEntry, originals[peerEntry]);
        if (outputs.length) {
          write(output, sentinel);
          for (const args of [[], ['--skip-nx-cache']]) {
            await expect(run(bundle, ...args)).rejects.toThrow(
              /overlaps.*audit-api:assemble/,
            );
            expect(readFileSync(join(workspace, output), 'utf8')).toBe(
              sentinel,
            );
          }
        } else {
          await expect(run(bundle, '--skip-nx-cache')).resolves.toContain(
            'Successfully ran',
          );
        }
      }

      write(peer, originals[peer]);
      await expect(run(checkTask)).resolves.toContain('Successfully ran');
      const repaired = JSON.parse(
        await nx('show', 'project', 'audit-api', '--json'),
      );
      expect(repaired.metadata.contractDiagnostics?.openapi).toBeUndefined();
    } finally {
      for (const [file, contents] of Object.entries(originals))
        write(file, contents);
      rmSync(join(workspace, output), { force: true });
    }
  },
  timeout,
);

it(
  'runs healthy Go generation with an invalid peer bundle whose outputs are disjoint',
  async () => {
    const peer = 'contracts/openapi/audit-api/project.json';
    const governance = 'openapi-governance/project.json';
    const output = `${generated}/${client}/generated/client.gen.go`;
    const originals = Object.fromEntries(
      [peer, governance, 'nx.json'].map((file) => [
        file,
        readFileSync(join(workspace, file), 'utf8'),
      ]),
    );
    const run = (task: string, ...args: string[]) =>
      nx('run', task, '--output-style=static', ...args);
    const goTask = `${client}:generate-go`;
    const checkTask = 'openapi-governance:check-graph';
    const setPeerOutputs = (outputs: string[]) =>
      json(peer, {
        ...JSON.parse(originals[peer]),
        targets: { assemble: { outputs } },
      });
    const assertHealthyGeneration = async () => {
      const { graph } = JSON.parse(await nx('graph', '--print'));
      expect(graph.dependencies[client]).toContainEqual(
        expect.objectContaining({ target: 'shipping-api' }),
      );
      expect(
        graph.nodes[client].data.metadata.contractDiagnostics?.['openapi-go'],
      ).toBeUndefined();
      expect(
        graph.nodes['audit-api'].data.metadata.contractDiagnostics.openapi,
      ).toContainEqual(
        expect.objectContaining({
          plugin: core,
          project: 'audit-api',
          file: peer,
          code: 'OPENAPI_GRAPH_BUNDLE_OUTPUT',
          message: expect.stringContaining('exactly one bundle file'),
        }),
      );
      await expect(run(checkTask)).rejects.toThrow(
        /OPENAPI_GRAPH_BUNDLE_OUTPUT.*exactly one bundle file/,
      );
      await expect(run(goTask, '--skip-nx-cache')).resolves.toContain(
        'Successfully ran',
      );
      expect(readFileSync(join(workspace, output), 'utf8')).toMatch(
        /^package shipping_client$/m,
      );
    };
    try {
      const config = JSON.parse(originals['nx.json']);
      for (const plugin of config.plugins)
        plugin.options.onGraphError = 'report';
      json('nx.json', config);
      const check = JSON.parse(originals[governance]);
      check.targets['check-graph'] = {
        executor: `${adapter}:check-graph`,
        cache: false,
      };
      json(governance, check);

      setPeerOutputs(['{projectRoot}/one.yaml', '{projectRoot}/two.yaml']);
      await assertHealthyGeneration();
      setPeerOutputs([]);
      await assertHealthyGeneration();

      await run(goTask);
      expect(taskLine(await run(goTask), goTask)).toContain('cache');
      const sentinel =
        readFileSync(join(workspace, output), 'utf8') +
        '\n// Keep the previous Go output.\n';
      write(output, sentinel);
      for (const claim of [
        `{workspaceRoot}/${output}`,
        '{workspaceRoot}/**/client.gen.go',
      ]) {
        setPeerOutputs(['{projectRoot}/one.yaml', claim]);
        for (const args of [[], ['--skip-nx-cache']]) {
          await expect(run(goTask, ...args)).rejects.toThrow(
            /audit-api:assemble/,
          );
          expect(readFileSync(join(workspace, output), 'utf8')).toBe(sentinel);
        }
      }

      write(peer, originals[peer]);
      await expect(run(checkTask)).resolves.toContain('Successfully ran');
      await expect(run(goTask, '--skip-nx-cache')).resolves.toContain(
        'Successfully ran',
      );
    } finally {
      for (const [file, contents] of Object.entries(originals))
        write(file, contents);
      rmSync(join(workspace, dirname(output)), {
        recursive: true,
        force: true,
      });
    }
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
      shipping,
      `${generated}/${server}`,
      `${generated}/${client}`,
    ]) {
      rmSync(join(workspace, path), { recursive: true });
    }
    for (const name of ['shipping-service', 'storefront']) {
      json(`apps/${name}/project.json`, { name, projectType: 'application' });
    }
    const projects: string[] = JSON.parse(
      await nx('show', 'projects', '--json'),
    );
    expect(projects).toEqual(
      expect.arrayContaining(['audit-api', 'shipping-service', 'storefront']),
    );
    for (const removed of ['shipping-api', server, client]) {
      expect(projects).not.toContain(removed);
    }

    await expect(check()).rejects.toThrow(
      /removed or no longer managed.*"shipping-api"/,
    );
  },
  timeout,
);
