import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  commandEnvironment,
  core,
  findExecutable,
  json,
  nxEntry,
  nxVersion,
  packageManager,
  read,
  run,
  success,
  timeout,
  withCoreRegistry,
  write,
} from './fixture.js';

const repository = fileURLToPath(new URL('../../../', import.meta.url));
const manager = process.env.TOOLKIT_E2E_NPM === 'true' ? 'npm' : 'pnpm';
const contract = 'contracts/shipping API';
const entry = `${contract}/openapi.json`;
const schema = `${contract}/quote-request.json`;
const internalContract = 'contracts/internal-shipping';
const internalSchema = `${internalContract}/quote-request.json`;
const reports = 'reports/comparison.json';
const bundle = 'dist/contracts/shipping-api/openapi.yaml';

interface Comparison {
  protocol: 'openapi';
  project: string;
  result: 'pass' | 'breaking' | 'error' | 'skipped-new';
  status: Comparison['result'];
  engine: { name: string; version: string | null };
  policy: { mode: 'enforce' | 'warn' };
  decision: 'pass' | 'warn' | 'fail';
  success: boolean;
  findings: {
    ruleId?: string;
    classification: string;
    severity?: string;
    action: string;
    location: string;
    message: string;
  }[];
  baseline: { sha?: string; entry?: string; file?: string };
  summary: string;
  changes: { rule: string; operation: string; path: string; summary: string }[];
}

let temporary: string;
let workspace: string;
let env: NodeJS.ProcessEnv;
let runtime: NodeJS.ProcessEnv;
let nx: string;
let sha: string;
let empty: string;
let brokenSnapshot: string;
let originalEntry: Buffer;

const spec = {
  openapi: '3.0.3',
  info: {
    title: 'Shipping API',
    version: '1.0.0',
    license: { name: 'MIT', url: 'https://opensource.org/license/mit' },
  },
  servers: [{ url: 'https://shipping.example.invalid' }],
  security: [],
  paths: {
    '/shipping/quotes': {
      post: {
        summary: 'Get a shipping quote',
        operationId: 'quote',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: './quote-request.json' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Shipping cost in US cents',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['priceCents'],
                  properties: { priceCents: { type: 'integer' } },
                },
              },
            },
          },
          '400': { description: 'Invalid postal code' },
        },
      },
    },
  },
};

function request(property?: 'optional' | 'required', file = schema) {
  json(workspace, file, {
    type: 'object',
    required:
      property === 'required'
        ? ['postalCode', 'deliveryMethod']
        : ['postalCode'],
    properties: {
      postalCode: { type: 'string' },
      ...(property ? { deliveryMethod: { type: 'string' } } : {}),
    },
  });
}

async function install(root = workspace) {
  await packageManager(
    root,
    env,
    manager,
    manager === 'pnpm'
      ? [
          'install',
          '--strict-peer-dependencies',
          '--store-dir',
          join(temporary, 'store'),
        ]
      : ['install', '--no-audit', '--no-fund', '--strict-peer-deps'],
  );
  return nxEntry(root);
}

function git(...args: string[]) {
  return success(workspace, env, 'git', args);
}

async function commit(message: string) {
  await git('add', '--all');
  await git(
    '-c',
    'user.name=OpenAPI fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '-qm',
    message,
  );
  return git('rev-parse', 'HEAD');
}

function nxSuccess(...args: string[]) {
  return success(workspace, runtime, process.execPath, [nx, ...args]);
}

async function compare(
  args: string[],
  expected: Comparison['result'],
  root = workspace,
  cli = nx,
  project = 'shipping-api',
) {
  // A previous report cannot satisfy the next check.
  rmSync(join(root, reports), { force: true });
  const result = await run(root, runtime, process.execPath, [
    cli,
    'run',
    `${project}:breaking`,
    '--output-style=static',
    '--format=json',
    `--reportFile=${reports}`,
    ...args,
  ]);
  expect(result.code, result.message).toBe(
    expected === 'pass' || expected === 'skipped-new' ? 0 : 1,
  );
  expect(existsSync(join(root, reports)), result.message).toBe(true);
  const report = read<Comparison>(root, reports);
  expect(report.result, report.summary).toBe(expected);
  return report;
}

beforeAll(async () => {
  if (!/^(?:23\.(?:[2-9]|\d{2,})|24\.\d+)\.\d+$/.test(nxVersion)) {
    throw new Error(
      `Set TOOLKIT_E2E_NX_VERSION to an exact supported version. Got ${nxVersion}.`,
    );
  }
  console.info(
    `Installed-package compatibility: OpenAPI Core, Nx ${nxVersion}, ${manager}`,
  );
  temporary = realpathSync(mkdtempSync(join(tmpdir(), 'openapi-core-')));
  workspace = join(temporary, 'workspace');
  mkdirSync(workspace);
  env = commandEnvironment();
  if (process.platform === 'win32') env.GIT_CONFIG_GLOBAL = 'NUL';
  env.npm_config_userconfig = join(temporary, 'npmrc');
  write(temporary, 'npmrc', 'registry=https://registry.npmjs.org/\n');
  const archive = join(temporary, 'openapi.tgz');
  await packageManager(join(repository, 'packages/openapi'), env, 'pnpm', [
    'pack',
    '--out',
    archive,
  ]);

  json(workspace, 'package.json', {
    name: 'openapi-core-fixture',
    private: true,
    devDependencies: { nx: nxVersion },
  });
  json(workspace, 'nx.json', { analytics: false, neverConnectToCloud: true });
  if (manager === 'pnpm') {
    write(
      workspace,
      'pnpm-workspace.yaml',
      'packages: []\nallowBuilds:\n  nx: true\n' +
        `storeDir: ${JSON.stringify(join(temporary, 'store'))}\n`,
    );
  }
  nx = await install();
  // Install the actual packed payload via Nx's initialization entry point.
  const published = read<{ name: string; version: string }>(
    join(repository, 'packages/openapi'),
    'package.json',
  );
  await withCoreRegistry(readFileSync(archive), published, async (registry) => {
    write(workspace, '.npmrc', `@hao-nx-toolkit:registry=${registry}/\n`);
    await success(workspace, env, process.execPath, [
      nx,
      'add',
      `${core}@${published.version}`,
      '--updatePackageScripts=false',
    ]);
  });
  const local = createRequire(join(workspace, 'package.json'));
  expect(local(`${core}/package.json`)).toMatchObject({
    version: published.version,
    peerDependencies: { nx: '^23.2.0 || ^24.0.0' },
  });
  expect(
    existsSync(join(workspace, 'node_modules/@hao-nx-toolkit/openapi-go')),
  ).toBe(false);
  const dependencyTree = readFileSync(
    join(
      workspace,
      manager === 'pnpm' ? 'pnpm-lock.yaml' : 'package-lock.json',
    ),
    'utf8',
  );
  expect(dependencyTree).not.toContain('@hao-nx-toolkit/openapi-go');
  expect(typeof local(`${core}/devkit`).readOpenApiPluginOptions).toBe(
    'function',
  );
  expect(
    read<{ version: string }>(
      workspace,
      'node_modules/@redocly/cli/package.json',
    ).version,
  ).toBe('2.97.0');
  expect(
    read<{ plugins: unknown[] }>(workspace, 'nx.json').plugins,
  ).toContainEqual({
    plugin: core,
  });

  const oasdiff = findExecutable('oasdiff', env);
  expect(await success(workspace, env, oasdiff, ['--version'])).toContain(
    '1.46.0',
  );
  runtime = { ...env };
  if (process.platform !== 'win32') {
    const tools = join(temporary, 'core-tools');
    mkdirSync(tools);
    symlinkSync(process.execPath, join(tools, 'node'));
    symlinkSync('/bin/sh', join(tools, 'sh'));
    symlinkSync(findExecutable(manager, env), join(tools, manager));
    symlinkSync(findExecutable('git', env), join(tools, 'git'));
    symlinkSync(oasdiff, join(tools, 'oasdiff'));
    runtime.PATH = tools;
    expect(spawnSync('go', ['version'], { env: runtime }).error).toMatchObject({
      code: 'ENOENT',
    });
  }

  await success(workspace, env, process.execPath, [
    nx,
    'generate',
    `${core}:init`,
    '--governance',
    '--skipInstall',
    '--no-interactive',
  ]);
  write(workspace, '.gitignore', '/node_modules/\n/.nx/\n/dist/\n/reports/\n');
  await git('init', '-q');
  empty = await commit('Register Core before creating any contract');
  await nxSuccess(
    'generate',
    `${core}:contract`,
    '--name=shipping-api',
    `--directory=${contract}`,
    '--format=json',
    '--layout=single',
    '--no-interactive',
  );
  await nxSuccess(
    'generate',
    `${core}:contract`,
    '--name=internal-shipping',
    `--directory=${internalContract}`,
    '--format=json',
    '--layout=single',
    '--no-interactive',
  );
  const internalProjectFile = `${internalContract}/project.json`;
  const internalProject = read<
    Record<string, unknown> & { metadata: { openapi: Record<string, unknown> } }
  >(workspace, internalProjectFile);
  json(workspace, internalProjectFile, {
    ...internalProject,
    metadata: {
      ...internalProject.metadata,
      openapi: {
        ...internalProject.metadata.openapi,
        breaking: { policy: { mode: 'warn' } },
      },
    },
  });
  json(workspace, `${internalContract}/openapi.json`, spec);
  request(undefined, internalSchema);
  json(workspace, entry, spec);
  originalEntry = readFileSync(join(workspace, entry));
  brokenSnapshot = await commit('Record a revision missing its request schema');
  request();
  sha = await commit('Track the request schema');
  await commit('Advance beyond the baseline for the shallow clone');
}, timeout);

afterAll(() => {
  if (temporary) rmSync(temporary, { recursive: true, force: true });
});

it(
  'lints, bundles and compares the Core package with no adapter installed',
  async () => {
    await nxSuccess('run', 'shipping-api:lint', '--output-style=static');
    await nxSuccess('run', 'shipping-api:bundle', '--output-style=static');
    expect(readFileSync(join(workspace, bundle), 'utf8')).toContain(
      '/shipping/quotes:',
    );
    const current = await compare([`--against=${sha}`], 'pass');
    expect(current.baseline.sha).toBe(sha);
    expect(current.changes).toEqual([]);
    write(
      workspace,
      'reports/archive.yaml',
      readFileSync(join(workspace, bundle)),
    );
    const archive = await compare(
      ['--baselineFile=reports/archive.yaml'],
      'pass',
    );
    expect(archive.baseline.file).toBe('reports/archive.yaml');
    const skipped = await compare(
      [`--against=${empty}`, '--onMissingBaseline=skip-new'],
      'skipped-new',
    );
    expect(skipped).toMatchObject({
      baseline: { sha: empty },
      status: 'skipped-new',
      decision: 'pass',
      success: true,
      findings: [],
    });
  },
  timeout,
);

it(
  'reports a required request field only when comparing in the breaking direction',
  async () => {
    const ref = 'comparison-base';
    await git('branch', ref, sha);
    request('required');
    const status = await git('status', '--porcelain');
    const index = await git('ls-files', '--stage');
    const report = await compare([`--against=${ref}`], 'breaking');
    expect(report.baseline.sha).toBe(sha);
    expect(report.changes).toContainEqual(
      expect.objectContaining({
        operation: 'POST',
        path: '/shipping/quotes',
        rule: 'new-required-request-property',
        summary: expect.stringContaining('deliveryMethod'),
      }),
    );
    expect(await git('status', '--porcelain')).toBe(status);
    expect(await git('ls-files', '--stage')).toBe(index);
    expect(readFileSync(join(workspace, entry))).toEqual(originalEntry);
    const requiredRevision = await commit('Require the delivery method');
    await git('branch', '-f', ref, requiredRevision);
    expect((await compare([`--against=${ref}`], 'pass')).baseline.sha).toBe(
      requiredRevision,
    );
    request('optional');
    expect((await compare([`--against=${ref}`], 'pass')).changes).toEqual([]);
    expect((await compare([`--against=${sha}`], 'pass')).changes).toEqual([]);
  },
  timeout,
);

it(
  'reports equivalent breaks independently for affected strict and internal contracts',
  async () => {
    const previous = readFileSync(join(workspace, schema));
    request('required');
    request('required', internalSchema);
    const finding = {
      ruleId: 'new-required-request-property',
      classification: 'breaking',
      severity: 'error',
      location: 'POST /shipping/quotes',
      message: expect.stringContaining('deliveryMethod'),
      section: 'paths',
      fingerprint: expect.any(String),
    };
    try {
      const result = await run(workspace, runtime, process.execPath, [
        nx,
        'affected',
        '-t',
        'breaking',
        `--base=${sha}`,
        `--against=${sha}`,
        '--output-style=static',
        '--format=json',
        '--reportFile=dist/reports/{protocol}/{projectName}.json',
      ]);
      expect(result.code, result.message).toBe(1);
      const shippingReport = 'dist/reports/openapi/shipping-api.json';
      const internalReport = 'dist/reports/openapi/internal-shipping.json';
      expect(existsSync(join(workspace, shippingReport)), result.message).toBe(
        true,
      );
      expect(existsSync(join(workspace, internalReport)), result.message).toBe(
        true,
      );
      const common = {
        protocol: 'openapi',
        baseline: { sha },
        engine: { name: 'oasdiff', version: '1.46.0' },
        status: 'breaking',
      };
      expect(read<Comparison>(workspace, shippingReport)).toMatchObject({
        ...common,
        project: 'shipping-api',
        policy: { mode: 'enforce' },
        decision: 'fail',
        success: false,
        findings: [expect.objectContaining({ ...finding, action: 'fail' })],
      });
      expect(read<Comparison>(workspace, internalReport)).toMatchObject({
        ...common,
        project: 'internal-shipping',
        policy: { mode: 'warn' },
        decision: 'warn',
        success: true,
        findings: [expect.objectContaining({ ...finding, action: 'warn' })],
      });

      const text = await nxSuccess(
        'run',
        'internal-shipping:breaking',
        `--against=${sha}`,
        '--output-style=static',
      );
      expect(text).toMatch(/breaking \(warn\)/);
      expect(text).toMatch(/\[error\] \(warn\) POST \/shipping\/quotes/);
      const override = await compare(
        [`--against=${sha}`, '--policy.mode=enforce'],
        'breaking',
        workspace,
        nx,
        'internal-shipping',
      );
      expect(override).toMatchObject({
        policy: { mode: 'enforce' },
        decision: 'fail',
        success: false,
      });
    } finally {
      write(workspace, schema, previous);
      request(undefined, internalSchema);
    }
  },
  timeout,
);

it(
  'uses the pinned Git policies for affected OpenAPI comparisons and reports their origins',
  async () => {
    const projects = [
      {
        name: 'shipping-api',
        root: contract,
        schema,
        current: 'warn',
        baseline: 'enforce',
        origin: 'default',
        decision: 'fail',
        success: false,
      },
      {
        name: 'internal-shipping',
        root: internalContract,
        schema: internalSchema,
        current: 'enforce',
        baseline: 'warn',
        origin: 'project',
        decision: 'warn',
        success: true,
      },
    ] as const;
    const files = projects.flatMap(({ root, schema }) => [
      `${root}/project.json`,
      schema,
    ]);
    const previous = files.map((file) => readFileSync(join(workspace, file)));
    try {
      for (const project of projects) {
        const file = `${project.root}/project.json`;
        const config = read<
          Record<string, unknown> & {
            metadata: { openapi: Record<string, unknown> };
          }
        >(workspace, file);
        config.metadata.openapi.breaking = {
          policy: { source: 'current', mode: project.current },
        };
        json(workspace, file, config);
        request('required', project.schema);
      }
      const comparison = await run(workspace, runtime, process.execPath, [
        nx,
        'affected',
        '-t',
        'breaking',
        '--base=HEAD',
        `--against=${sha}`,
        '--policy.source=baseline',
        '--output-style=static',
        '--format=json',
        '--reportFile=reports/baseline-{projectName}.json',
      ]);
      expect(comparison.code, comparison.message).toBe(1);
      for (const project of projects) {
        const file = `reports/baseline-${project.name}.json`;
        expect(existsSync(join(workspace, file)), comparison.message).toBe(
          true,
        );
        const report = read<Comparison>(workspace, file);
        expect(report).toMatchObject({
          baseline: { sha },
          project: project.name,
          policy: { source: 'baseline', mode: project.baseline },
          policyOrigin: {
            revision: sha,
            project: project.name,
            fields: { mode: project.origin },
          },
          status: 'breaking',
          decision: project.decision,
          success: project.success,
          findings: [
            expect.objectContaining({
              ruleId: 'new-required-request-property',
              action: project.decision,
            }),
          ],
        });
        expect(comparison.stdout).toContain(JSON.stringify(report, null, 2));
      }
      const text = await nxSuccess(
        'run',
        'internal-shipping:breaking',
        `--against=${sha}`,
        '--policy.source=baseline',
        '--output-style=static',
      );
      expect(text).toContain('breaking (warn)');
      expect(text).toContain('Policy: warn.');
      expect(text).toContain(
        `Policy source: baseline. Revision: ${sha}. Historical project: internal-shipping. Mode origin: project.`,
      );
    } finally {
      files.forEach((file, index) => write(workspace, file, previous[index]));
    }
  },
  timeout,
);

it(
  'uses native project severity levels and keeps invalid overrides blocking in warn mode',
  async () => {
    const projectFile = `${contract}/project.json`;
    const originalConfig = readFileSync(join(workspace, projectFile));
    const originalRequest = readFileSync(join(workspace, schema));
    const project = read<
      Record<string, unknown> & {
        metadata: { openapi: Record<string, unknown> };
      }
    >(workspace, projectFile);
    const levels = `${contract}/severity-levels.txt`;
    const ruleId = 'new-required-request-property';
    json(workspace, projectFile, {
      ...project,
      metadata: {
        ...project.metadata,
        openapi: {
          ...project.metadata.openapi,
          breaking: { severityLevels: 'severity-levels.txt' },
        },
      },
    });
    request('required');
    try {
      write(workspace, levels, `${ruleId} warn\n`);
      const advisory = await compare(
        [`--against=${sha}`, '--failOn=error'],
        'pass',
      );
      expect(advisory).toMatchObject({
        decision: 'warn',
        success: true,
        findings: [
          expect.objectContaining({
            severity: 'warning',
            level: 2,
            ruleId,
            action: 'warn',
          }),
        ],
      });
      const blocking = await compare(
        [`--against=${sha}`, '--failOn=warning'],
        'breaking',
      );
      expect(blocking).toMatchObject({
        decision: 'fail',
        success: false,
        findings: [
          expect.objectContaining({
            severity: 'warning',
            level: 2,
            ruleId,
            action: 'fail',
          }),
        ],
      });
      write(workspace, levels, `${ruleId} invalid\n`);
      const invalid = await compare(
        [`--against=${sha}`, '--policy.mode=warn'],
        'error',
      );
      expect(invalid).toMatchObject({
        decision: 'fail',
        success: false,
        summary: expect.stringMatching(/severity.levels.*invalid level/s),
      });
    } finally {
      write(workspace, projectFile, originalConfig);
      write(workspace, schema, originalRequest);
      rmSync(join(workspace, levels), { force: true });
    }
  },
  timeout,
);

it(
  'rejects an unknown SHA, a corrupt artifact and a missing historical reference',
  async () => {
    for (const [source, diagnostic] of [
      [`--against=${'0'.repeat(40)}`, /resolve.*Git baseline/i],
      [
        `--against=${brokenSnapshot}`,
        /Missing tracked baseline file.*quote-request/,
      ],
      [
        '--baselineFile=reports/corrupt.yaml',
        /Expected an OpenAPI|parse|YAML/i,
      ],
    ] as const) {
      write(
        workspace,
        'reports/corrupt.yaml',
        'this is not an OpenAPI document\n',
      );
      const { summary } = await compare(
        [source, '--onMissingBaseline=skip-new', '--policy.mode=warn'],
        'error',
      );
      expect(summary).toMatch(diagnostic);
    }
  },
  timeout,
);

it(
  'suggests fetching history when the selected baseline is absent from a shallow clone',
  async () => {
    const clone = join(temporary, 'shallow');
    await git('clone', '--depth=1', pathToFileURL(workspace).href, clone);
    rmSync(join(clone, '.npmrc'), { force: true });
    rmSync(join(clone, 'pnpm-lock.yaml'), { force: true });
    rmSync(join(clone, 'package-lock.json'), { force: true });
    json(clone, 'package.json', {
      name: 'openapi-shallow-fixture',
      private: true,
      devDependencies: {
        nx: nxVersion,
        '@redocly/cli': '2.97.0',
        [core]: 'file:../openapi.tgz',
      },
    });
    const cloneNx = await install(clone);
    const report = await compare(
      [`--against=${sha}`, '--onMissingBaseline=skip-new'],
      'error',
      clone,
      cloneNx,
    );
    expect(report.summary).toMatch(/shallow/i);
    expect(report.summary).toMatch(/fetch/i);
  },
  timeout,
);

it(
  'prevents a custom bundle destination from replacing another contract entry',
  async () => {
    const configuration = readFileSync(join(workspace, 'nx.json'));
    const other = 'openapi-artifacts/shipping-api';
    const otherEntry = other + '/openapi.yaml';
    const original = JSON.stringify(spec).replace(
      './quote-request.json',
      '#/components/schemas/PostalCode',
    );
    // The conflicting entry is a valid contract document with an independent schema.
    const protectedContract = {
      ...JSON.parse(original),
      components: { schemas: { PostalCode: { type: 'string' } } },
    };
    try {
      json(workspace, other + '/project.json', {
        name: 'protected-contract',
        metadata: { openapi: { entry: 'openapi.yaml' } },
      });
      write(workspace, otherEntry, JSON.stringify(protectedContract));
      write(workspace, other + '/redocly.yaml', 'extends: [recommended]');
      const before = readFileSync(join(workspace, otherEntry));
      json(workspace, 'nx.json', {
        ...JSON.parse(configuration.toString()),
        plugins: [
          { plugin: core, options: { bundleDirectory: 'openapi-artifacts' } },
        ],
      });

      const result = await run(workspace, runtime, process.execPath, [
        nx,
        'run',
        'shipping-api:bundle',
        '--output-style=static',
      ]);
      expect(result.code, result.message).toBe(1);
      expect(result.message).toMatch(
        /shipping-api:bundle bundle output.*overlaps.*openapi-artifacts\/shipping-api\/openapi.yaml/,
      );
      expect(readFileSync(join(workspace, otherEntry))).toEqual(before);
    } finally {
      write(workspace, 'nx.json', configuration);
      rmSync(join(workspace, 'openapi-artifacts'), {
        recursive: true,
        force: true,
      });
    }
  },
  timeout,
);

it(
  'restores a literal bracketed bundle without restoring unrelated files',
  async () => {
    const configuration = readFileSync(join(workspace, 'nx.json'));
    const bundleDirectory = 'dist/[ab] {spec,test}';
    const output = join(
      workspace,
      bundleDirectory,
      'shipping-api/openapi.yaml',
    );
    const sentinel = 'dist/unrelated-cache-sentinel.txt';
    try {
      write(workspace, sentinel, 'before bundling');
      json(workspace, 'nx.json', {
        ...JSON.parse(configuration.toString()),
        plugins: [{ plugin: core, options: { bundleDirectory } }],
      });
      await nxSuccess('run', 'shipping-api:bundle', '--output-style=static');
      const contents = readFileSync(output);
      rmSync(output);
      write(workspace, sentinel, 'after bundling');
      const replay = await nxSuccess(
        'run',
        'shipping-api:bundle',
        '--output-style=static',
      );
      expect(replay).toMatch(
        /> nx run shipping-api:bundle[^\n]*\[local cache\]/,
      );
      expect(existsSync(output), replay).toBe(true);
      expect(readFileSync(output)).toEqual(contents);
      expect(readFileSync(join(workspace, sentinel), 'utf8')).toBe(
        'after bundling',
      );
    } finally {
      write(workspace, 'nx.json', configuration);
      rmSync(join(workspace, bundleDirectory), {
        recursive: true,
        force: true,
      });
      rmSync(join(workspace, sentinel), { force: true });
    }
  },
  timeout,
);

it.each(['!unbounded/specs', 'dist/bundles (API)'])(
  'rejects a bundle directory that Nx cannot cache safely at %s',
  async (bundleDirectory) => {
    const configuration = readFileSync(join(workspace, 'nx.json'));
    const graph = await nxSuccess('show', 'projects', '--json');
    try {
      json(workspace, 'nx.json', {
        ...JSON.parse(configuration.toString()),
        plugins: [{ plugin: core, options: { bundleDirectory } }],
      });
      const rejected = await run(workspace, runtime, process.execPath, [
        nx,
        'generate',
        `${core}:contract`,
        '--name=unsafe-output',
      ]);
      expect(rejected.code).toBe(1);
      expect(rejected.message).toMatch(
        /bundleDirectory.*cannot be safely cached on Nx 23.2/,
      );
      expect(existsSync(join(workspace, bundleDirectory))).toBe(false);
      expect(
        existsSync(join(workspace, 'contracts/openapi/unsafe-output')),
      ).toBe(false);
    } finally {
      write(workspace, 'nx.json', configuration);
    }
    expect(
      JSON.parse(await nxSuccess('show', 'projects', '--json')).sort(),
    ).toEqual(JSON.parse(graph).sort());
  },
  timeout,
);

it(
  'blocks a renamed target with missing prerequisites before an existing bundle can be compared',
  async () => {
    const configuration = readFileSync(join(workspace, 'nx.json'));
    const projectFile = contract + '/project.json';
    const project = readFileSync(join(workspace, projectFile));
    try {
      json(workspace, 'nx.json', {
        ...JSON.parse(configuration.toString()),
        plugins: [
          {
            plugin: core,
            options: {
              lintTargetName: 'verify-spec',
              bundleTargetName: 'assemble-spec',
              breakingTargetName: 'compare-spec',
            },
          },
        ],
      });
      await nxSuccess(
        'run',
        'shipping-api:assemble-spec',
        '--output-style=static',
      );
      const previousBundle = readFileSync(join(workspace, bundle));
      for (const [target, prerequisite] of [
        ['assemble-spec', 'verify-spec'],
        ['compare-spec', 'assemble-spec'],
      ]) {
        json(workspace, projectFile, {
          ...JSON.parse(project.toString()),
          targets: { [target]: { dependsOn: [] } },
        });
        const result = await run(workspace, runtime, process.execPath, [
          nx,
          'run',
          'shipping-api:compare-spec',
          '--against=' + sha,
          '--output-style=static',
        ]);
        expect(result.code, result.message).toBe(1);
        expect(result.message).toContain(
          'shipping-api:' +
            target +
            ' must depend directly on shipping-api:' +
            prerequisite,
        );
        expect(readFileSync(join(workspace, bundle))).toEqual(previousBundle);
      }
    } finally {
      write(workspace, 'nx.json', configuration);
      write(workspace, projectFile, project);
    }
  },
  timeout,
);

it(
  'rejects conflicting contract and adopt inputs before writing and leaves the graph usable',
  async () => {
    const config = readFileSync(join(workspace, 'nx.json'));
    const root = 'contracts/openapi/preflight-api';
    const file = `${root}/openapi.yaml`;
    const safeRoot = 'contracts/preflight-safe';
    async function generate(command: string, ...options: string[]) {
      return run(workspace, runtime, process.execPath, [
        nx,
        'generate',
        `${core}:${command}`,
        '--name=preflight-api',
        '--no-interactive',
        ...options,
      ]);
    }
    try {
      const existing = read<Record<string, unknown>>(workspace, 'nx.json');
      json(workspace, 'nx.json', {
        ...existing,
        plugins: [
          {
            plugin: core,
            options: { bundleDirectory: 'contracts/openapi' },
          },
        ],
      });
      const before = await nxSuccess('show', 'projects', '--json');
      const scaffold = await generate('contract');
      expect(scaffold.code, scaffold.message).toBe(1);
      expect(scaffold.message).toMatch(
        /preflight-api:bundle.*contracts\/openapi\/preflight-api\/openapi.yaml.*bundleDirectory/,
      );
      expect(existsSync(join(workspace, root))).toBe(false);
      expect(await nxSuccess('show', 'projects', '--json')).toBe(before);

      write(workspace, file, JSON.stringify(spec));
      const contents = readFileSync(join(workspace, file));
      const adopt = await generate(
        'adopt',
        `--directory=${root}`,
        '--entry=openapi.yaml',
      );
      expect(adopt.code, adopt.message).toBe(1);
      expect(adopt.message).toMatch(
        /preflight-api:bundle.*contracts\/openapi\/preflight-api\/openapi.yaml.*bundleDirectory/,
      );
      expect(readFileSync(join(workspace, file))).toEqual(contents);
      expect(existsSync(join(workspace, root, 'project.json'))).toBe(false);
      expect(existsSync(join(workspace, root, 'redocly.yaml'))).toBe(false);
      expect(await nxSuccess('show', 'projects', '--json')).toBe(before);

      // A different project root keeps the source separate from its bundle.
      const valid = await generate('contract', `--directory=${safeRoot}`);
      expect(valid.code, valid.message).toBe(0);
      expect(
        JSON.parse(await nxSuccess('show', 'projects', '--json')),
      ).toContain('preflight-api');
    } finally {
      rmSync(join(workspace, safeRoot), { recursive: true, force: true });
      write(workspace, 'nx.json', config);
      rmSync(join(workspace, root), { recursive: true, force: true });
    }
  },
  timeout,
);

it(
  'rejects a new bundle over a local fragment used by an existing contract',
  async () => {
    const config = readFileSync(join(workspace, 'nx.json'));
    const specification = readFileSync(join(workspace, entry));
    const conflict = `${contract}/cross-contract/openapi.yaml`;
    const fragment = 'type: string\n';
    const root = 'contracts/preflight-cross';
    try {
      const existing = read<Record<string, unknown>>(workspace, 'nx.json');
      json(workspace, 'nx.json', {
        ...existing,
        plugins: [{ plugin: core, options: { bundleDirectory: contract } }],
      });
      write(workspace, conflict, fragment);
      json(workspace, entry, {
        ...spec,
        components: {
          schemas: { PostalCode: { $ref: './cross-contract/openapi.yaml' } },
        },
      });
      const before = await nxSuccess('show', 'projects', '--json');
      const result = await run(workspace, runtime, process.execPath, [
        nx,
        'generate',
        `${core}:contract`,
        '--name=cross-contract',
        `--directory=${root}`,
        '--no-interactive',
      ]);
      expect(result.code, result.message).toBe(1);
      expect(result.message).toMatch(
        /cross-contract:bundle.*shipping API\/cross-contract\/openapi.yaml.*bundleDirectory/,
      );
      expect(readFileSync(join(workspace, conflict), 'utf8')).toBe(fragment);
      expect(existsSync(join(workspace, root))).toBe(false);
      expect(await nxSuccess('show', 'projects', '--json')).toBe(before);
    } finally {
      write(workspace, 'nx.json', config);
      write(workspace, entry, specification);
      rmSync(join(workspace, contract, 'cross-contract'), {
        recursive: true,
        force: true,
      });
      rmSync(join(workspace, root), { recursive: true, force: true });
    }
  },
  timeout,
);

it(
  'validates missing, ignored and undeclared adoption inputs before writing',
  async () => {
    const root = 'legacy/preflight';
    const projectFile = `${root}/project.json`;
    const file = `${root}/openapi.yaml`;
    const configFile = `${root}/redocly.yaml`;
    const shared = 'legacy/shared';
    const sharedFile = `${shared}/postal-code.yaml`;
    const ignoreFile = join(workspace, '.nxignore');
    const ignore = existsSync(ignoreFile)
      ? readFileSync(ignoreFile)
      : undefined;
    const initialGraph = JSON.parse(
      await nxSuccess('show', 'projects', '--json'),
    ).sort();
    const name = 'legacy-preflight';
    const args = [
      nx,
      'generate',
      `${core}:adopt`,
      `--name=${name}`,
      `--directory=${root}`,
      '--entry=openapi.yaml',
      '--no-interactive',
    ];
    const withReference = (reference: string) =>
      JSON.stringify({
        openapi: '3.0.3',
        info: { title: 'Legacy API', version: '1.0.0' },
        paths: {},
        components: { schemas: { PostalCode: { $ref: reference } } },
      });
    async function reject(expected: RegExp, contents: string) {
      const before = JSON.parse(
        await nxSuccess('show', 'projects', '--json'),
      ).sort();
      const blocked = await run(workspace, runtime, process.execPath, args);
      expect(blocked.code, blocked.message).toBe(1);
      expect(blocked.message).toMatch(expected);
      expect(readFileSync(join(workspace, file), 'utf8')).toBe(contents);
      expect(existsSync(join(workspace, projectFile))).toBe(false);
      expect(existsSync(join(workspace, configFile))).toBe(false);
      expect(
        JSON.parse(await nxSuccess('show', 'projects', '--json')).sort(),
      ).toEqual(before);
    }

    try {
      const missing = withReference('./missing.yaml');
      write(workspace, file, missing);
      await reject(/legacy\/preflight\/missing.yaml.*existing file/, missing);

      const ignored = withReference('./ignored.yaml');
      write(workspace, file, ignored);
      write(workspace, `${root}/ignored.yaml`, 'type: string\n');
      write(
        workspace,
        '.nxignore',
        `${ignore?.toString() ?? ''}\n/${root}/ignored.yaml\n`,
      );
      await reject(
        /legacy\/preflight\/ignored.yaml.*cannot be tracked by Nx/,
        ignored,
      );

      const linked = withReference('../shared/postal-code.yaml');
      write(workspace, file, linked);
      json(workspace, `${shared}/project.json`, { name: 'legacy-shared' });
      write(workspace, sharedFile, 'type: string\n');
      await reject(
        /legacy\/shared\/postal-code.yaml.*implicitDependencies.*legacy-shared/,
        linked,
      );

      json(workspace, projectFile, {
        name,
        implicitDependencies: ['legacy-shared'],
      });
      const adopted = await run(workspace, runtime, process.execPath, args);
      expect(adopted.code, adopted.message).toBe(0);
      expect(readFileSync(join(workspace, file), 'utf8')).toBe(linked);
      expect(existsSync(join(workspace, configFile))).toBe(true);
      expect(read(workspace, projectFile)).toMatchObject({
        implicitDependencies: ['legacy-shared'],
        metadata: { openapi: { entry: 'openapi.yaml' } },
      });
      expect(
        JSON.parse(await nxSuccess('show', 'projects', '--json')),
      ).toContain(name);
    } finally {
      rmSync(join(workspace, root), { recursive: true, force: true });
      rmSync(join(workspace, shared), { recursive: true, force: true });
      if (ignore) write(workspace, '.nxignore', ignore);
      else rmSync(ignoreFile, { force: true });
    }
    expect(
      JSON.parse(await nxSuccess('show', 'projects', '--json')).sort(),
    ).toEqual(initialGraph);
  },
  timeout,
);

it(
  'refuses adoption when its planned Redocly configuration is ignored',
  async () => {
    const directory = 'legacy/planned-ignore';
    const config = `${directory}/redocly.yaml`;
    const original = JSON.stringify({ ...spec, paths: {} });
    const ignorePath = join(workspace, '.nxignore');
    const prior = existsSync(ignorePath) ? readFileSync(ignorePath) : undefined;
    const args = [
      nx,
      'generate',
      `${core}:adopt`,
      '--name=legacy-planned-ignore',
      `--directory=${directory}`,
      '--entry=openapi.json',
      '--no-interactive',
    ];
    try {
      write(workspace, `${directory}/openapi.json`, original);
      write(workspace, `${directory}/.gitignore`, '!redocly.yaml\n');
      write(workspace, '.nxignore', `${prior?.toString() ?? ''}\n/${config}\n`);
      const before = await nxSuccess('show', 'projects', '--json');
      const rejected = await run(workspace, runtime, process.execPath, args);
      expect(rejected.code, rejected.message).toBe(1);
      expect(rejected.message).toMatch(/redocly.yaml.*ignored by Nx.*nxignore/);
      expect(readdirSync(join(workspace, directory)).sort()).toEqual([
        '.gitignore',
        'openapi.json',
      ]);
      expect(
        readFileSync(join(workspace, directory, 'openapi.json'), 'utf8'),
      ).toBe(original);
      expect(await nxSuccess('show', 'projects', '--json')).toBe(before);

      write(workspace, `${directory}/.gitignore`, 'redocly.yaml\n');
      write(
        workspace,
        '.nxignore',
        `${prior?.toString() ?? ''}\n/${config}\n!/${config}\n`,
      );
      await nxSuccess(...args.slice(1));
      expect(existsSync(join(workspace, config))).toBe(true);
      expect(
        JSON.parse(await nxSuccess('show', 'projects', '--json')),
      ).toContain('legacy-planned-ignore');
    } finally {
      rmSync(join(workspace, directory), { recursive: true, force: true });
      if (prior) write(workspace, '.nxignore', prior);
      else rmSync(ignorePath, { force: true });
    }
  },
  timeout,
);

it(
  'checks all proposed contract files and rejects an ignored ancestor',
  async () => {
    const directory = 'contracts/planned-ignore';
    const fragment = `${directory}/paths/status.yaml`;
    const ignorePath = join(workspace, '.nxignore');
    const prior = existsSync(ignorePath) ? readFileSync(ignorePath) : undefined;
    const args = [
      nx,
      'generate',
      `${core}:contract`,
      '--name=contract-planned-ignore',
      `--directory=${directory}`,
      '--layout=modular',
      '--no-interactive',
    ];
    try {
      write(workspace, `${directory}/.gitignore`, '/paths/\n');
      write(
        workspace,
        '.nxignore',
        `${prior?.toString() ?? ''}\n!/${fragment}\n`,
      );
      const before = await nxSuccess('show', 'projects', '--json');
      const rejected = await run(workspace, runtime, process.execPath, args);
      expect(rejected.code, rejected.message).toBe(1);
      expect(rejected.message).toContain(
        `Cannot write "${fragment}" because it is ignored by Nx`,
      );
      expect(readdirSync(join(workspace, directory))).toEqual(['.gitignore']);
      expect(await nxSuccess('show', 'projects', '--json')).toBe(before);

      write(workspace, `${directory}/.gitignore`, '/paths/*\n');
      await nxSuccess(...args.slice(1));
      expect(existsSync(join(workspace, fragment))).toBe(true);
      expect(
        JSON.parse(await nxSuccess('show', 'projects', '--json')),
      ).toContain('contract-planned-ignore');
    } finally {
      rmSync(join(workspace, directory), { recursive: true, force: true });
      if (prior) write(workspace, '.nxignore', prior);
      else rmSync(ignorePath, { force: true });
    }
  },
  timeout,
);

it(
  'refuses an ignored governance project before changing workspace configuration',
  async () => {
    const directory = 'openapi-governance';
    const manifest = readFileSync(join(workspace, 'package.json'));
    const config = readFileSync(join(workspace, 'nx.json'));
    const ignorePath = join(workspace, '.nxignore');
    const prior = existsSync(ignorePath) ? readFileSync(ignorePath) : undefined;
    const backup = join(temporary, 'governance-backup');
    const args = [
      nx,
      'generate',
      `${core}:init`,
      '--governance',
      '--skipInstall',
      '--skipFormat',
      '--no-interactive',
    ];
    renameSync(join(workspace, directory), backup);
    try {
      write(
        workspace,
        '.nxignore',
        `${prior?.toString() ?? ''}\n/${directory}/project.json\n`,
      );
      const before = await nxSuccess('show', 'projects', '--json');
      const rejected = await run(workspace, runtime, process.execPath, args);
      expect(rejected.code, rejected.message).toBe(1);
      expect(rejected.message).toMatch(
        /openapi-governance\/project.json.*ignored by Nx/,
      );
      expect(existsSync(join(workspace, directory))).toBe(false);
      expect(readFileSync(join(workspace, 'package.json'))).toEqual(manifest);
      expect(readFileSync(join(workspace, 'nx.json'))).toEqual(config);
      expect(await nxSuccess('show', 'projects', '--json')).toBe(before);

      write(workspace, '.nxignore', prior ?? '');
      await nxSuccess(...args.slice(1));
      expect(
        JSON.parse(await nxSuccess('show', 'projects', '--json')),
      ).toContain(directory);
    } finally {
      rmSync(join(workspace, directory), { recursive: true, force: true });
      renameSync(backup, join(workspace, directory));
      if (prior) write(workspace, '.nxignore', prior);
      else rmSync(ignorePath, { force: true });
    }
  },
  timeout,
);

it(
  'detects deletion independently and tracks preserved identity across a move and explicit rename',
  async () => {
    const check = 'openapi-governance:check-deletions';
    const moved = 'contracts/moved API';
    request();
    renameSync(join(workspace, contract), join(workspace, moved));
    expect(
      await nxSuccess(
        'run',
        check,
        `--against=${sha}`,
        '--output-style=static',
      ),
    ).toContain('are accounted for');
    const report = await compare([`--against=${sha}`], 'pass');
    expect(report.baseline.entry).toBe(entry);
    const project = read<Record<string, unknown>>(
      workspace,
      `${moved}/project.json`,
    );
    json(workspace, `${moved}/project.json`, {
      ...project,
      name: 'shipping-v2',
    });
    expect(
      (
        await compare(
          [`--against=${sha}`, '--onMissingBaseline=skip-new'],
          'error',
          workspace,
          nx,
          'shipping-v2',
        )
      ).summary,
    ).toContain('shipping-api');
    const nxJson = read<Record<string, unknown>>(workspace, 'nx.json');
    json(workspace, 'nx.json', {
      ...nxJson,
      plugins: [
        {
          plugin: core,
          options: { breaking: { renames: { 'shipping-api': 'shipping-v2' } } },
        },
      ],
    });
    await nxSuccess('run', check, `--against=${sha}`);
    json(workspace, `${moved}/quote-request.json`, {
      type: 'object',
      required: ['postalCode', 'deliveryMethod'],
      properties: {
        postalCode: { type: 'string' },
        deliveryMethod: { type: 'string' },
      },
    });
    expect(
      (
        await compare(
          [`--against=${sha}`],
          'breaking',
          workspace,
          nx,
          'shipping-v2',
        )
      ).baseline.entry,
    ).toBe(entry);
    json(workspace, 'nx.json', nxJson);
    rmSync(join(workspace, moved), { recursive: true });
    expect(
      JSON.parse(await nxSuccess('show', 'projects', '--json')),
    ).not.toContain('shipping-api');
    json(workspace, 'nx.json', {
      ...nxJson,
      plugins: [
        { plugin: core, options: { breaking: { policy: { mode: 'warn' } } } },
      ],
    });
    const deletion = await run(workspace, runtime, process.execPath, [
      nx,
      'run',
      check,
      `--against=${sha}`,
      '--output-style=static',
    ]);
    expect(deletion.code, deletion.message).toBe(1);
    expect(deletion.message).toMatch(
      /removed or no longer managed.*shipping-api/,
    );
  },
  timeout,
);
