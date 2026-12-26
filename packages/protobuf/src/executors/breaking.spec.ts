import type { ExecutorContext } from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toolVersions } from '../tools/versions';
import breaking from './breaking';
import checkDeletions from './check-deletions';

const packageName = '@bufbuild/buf';
const version = toolVersions[packageName];
const bufFinding = {
  path: 'api.proto',
  start_line: 4,
  start_column: 3,
  end_line: 4,
  end_column: 18,
  type: 'FIELD_SAME_TYPE',
  message: 'Field "status" changed type from "string" to "int32".',
};

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'protobuf-breaking-'));
  const buf = join(root, 'node_modules', packageName);
  mkdirSync(buf, { recursive: true });
  writeFileSync(
    join(buf, 'package.json'),
    JSON.stringify({ version, bin: { buf: 'buf.cjs' } }),
  );
  respondWith(JSON.stringify(bufFinding));
  writeFileSync(join(root, 'reference.binpb'), 'fixture baseline');
});

function respondWith(output: string) {
  const buf = join(root, 'node_modules', packageName);
  writeFileSync(
    join(buf, 'buf.cjs'),
    `
    if (process.argv[2] === '--version') {
      console.log(${JSON.stringify(version)});
    } else if (process.argv[2] === 'build') {
      const output = process.argv[process.argv.indexOf('--output') + 1];
      require('node:fs').writeFileSync(output, 'fixture image');
    } else if (process.argv[2] === 'breaking') {
      process.stdout.write(${JSON.stringify(output)});
      process.exitCode = 100;
    } else {
      console.error('Unexpected Buf command');
      process.exitCode = 1;
    }
  `,
  );
}

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function contract(name: string, settings?: object): ExecutorContext {
  const outputPath = 'dist/' + name + '/schema.binpb';
  mkdirSync(join(root, name));
  writeFileSync(join(root, name, 'buf.yaml'), 'version: v2\n');
  mkdirSync(join(root, 'dist', name), { recursive: true });
  writeFileSync(join(root, outputPath), 'fixture current image');
  const data = {
    root: name,
    metadata: {
      protobuf: { config: 'buf.yaml', breaking: settings },
      protobufModule: '.',
    },
    targets: {
      bundle: {
        executor: '@hao-nx-toolkit/protobuf:bundle',
        options: { outputPath },
        outputs: ['{workspaceRoot}/' + outputPath],
      },
    },
  };
  writeFileSync(
    join(root, name, 'project.json'),
    JSON.stringify({ name, ...data }),
  );
  return {
    root,
    cwd: root,
    projectName: name,
    projectGraph: {
      nodes: { [name]: { name, type: 'lib', data } },
      dependencies: {},
    },
    projectsConfigurations: { version: 2, projects: { [name]: data } },
    nxJsonConfiguration: {},
    isVerbose: false,
  };
}

it('retains the same native breaking finding when only the internal contract warns', async () => {
  for (const [name, mode, decision, success] of [
    ['public-api', 'enforce', 'fail', false],
    ['internal-api', 'warn', 'warn', true],
  ] as const) {
    const settings = mode === 'warn' ? { policy: { mode } } : undefined;
    const result = await breaking(
      {
        baselineFile: 'reference.binpb',
        format: 'json',
        reportFile: 'reports/{protocol}/{projectName}.json',
      },
      contract(name, settings),
    );
    expect(result).toEqual({ success });
    const report = JSON.parse(
      readFileSync(join(root, 'reports/protobuf', name + '.json'), 'utf8'),
    );
    expect(report).toMatchObject({
      protocol: 'protobuf',
      project: name,
      baseline: expect.stringMatching(/^artifact:reference\.binpb#sha256:/),
      revision: expect.any(String),
      engine: { name: 'buf', version },
      policy: { mode },
      status: 'breaking',
      decision,
      success,
      findings: [
        {
          ruleId: 'FIELD_SAME_TYPE',
          severity: 'error',
          classification: 'breaking',
          action: decision,
          location: 'api.proto:4:3',
          message: bufFinding.message,
        },
      ],
    });
  }
});

it('prints a warning decision after the status and baseline in the text report', async () => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const result = await breaking(
      { baselineFile: 'reference.binpb', format: 'text' },
      contract('internal-api', { policy: { mode: 'warn' } }),
    );
    expect(result).toEqual({ success: true });
    expect(output.mock.lastCall?.[0]).toMatch(
      /^protobuf:internal-api: breaking against artifact:reference\.binpb#sha256:[a-f0-9]{64} \(decision: warn, policy: warn\)$/m,
    );
  } finally {
    output.mockRestore();
  }
});

it('blocks a Buf comparison when the breaking response contains no usable diagnostic', async () => {
  respondWith('{}');
  const reportFile = 'malformed.json';
  const result = await breaking(
    { baselineFile: 'reference.binpb', format: 'json', reportFile },
    contract('internal-api', { policy: { mode: 'warn' } }),
  );
  expect(result).toEqual({ success: false });
  expect(
    JSON.parse(readFileSync(join(root, reportFile), 'utf8')),
  ).toMatchObject({
    status: 'error',
    policy: { mode: 'warn' },
    decision: 'fail',
    success: false,
    findings: [
      {
        action: 'fail',
        message: expect.stringMatching(
          /Buf returned invalid breaking diagnostics.*pinned Buf/i,
        ),
      },
    ],
  });
});

it('reports a failed task when the requested report would overwrite another file', async () => {
  const reportFile = 'existing.json';
  const unrelated = '{"userData":"keep"}';
  writeFileSync(join(root, reportFile), unrelated);
  const output = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const result = await breaking(
      { baselineFile: 'reference.binpb', format: 'json', reportFile },
      contract('internal-api', { policy: { mode: 'warn' } }),
    );
    expect(result).toEqual({ success: false });
    expect(JSON.parse(output.mock.lastCall?.[0])).toMatchObject({
      status: 'error',
      decision: 'fail',
      success: false,
      findings: [
        { action: 'warn', ruleId: 'FIELD_SAME_TYPE' },
        {
          action: 'fail',
          message: expect.stringMatching(
            /reportFile "existing\.json".*Cannot overwrite/,
          ),
        },
      ],
    });
    expect(readFileSync(join(root, reportFile), 'utf8')).toBe(unrelated);
  } finally {
    output.mockRestore();
  }
});

it('rejects an invalid project policy even when the workspace warns', async () => {
  const context = contract('internal-api', { policy: 'warn' });
  context.nxJsonConfiguration.plugins = [
    {
      plugin: '@hao-nx-toolkit/protobuf',
      options: { breaking: { policy: { mode: 'warn' } } },
    },
  ];
  const reportFile = 'invalid-policy.json';
  const result = await breaking(
    { baselineFile: 'reference.binpb', format: 'json', reportFile },
    context,
  );
  expect(result).toEqual({ success: false });
  expect(
    JSON.parse(readFileSync(join(root, reportFile), 'utf8')),
  ).toMatchObject({
    status: 'error',
    decision: 'fail',
    findings: [
      {
        action: 'fail',
        message: expect.stringMatching(
          /metadata\.protobuf\.breaking\.policy.*object/,
        ),
      },
    ],
  });
});

it('inherits the workspace policy from the Protobuf registration that scans the contract', async () => {
  const context = contract('internal-api', { policy: {} });
  context.nxJsonConfiguration.plugins = [
    {
      plugin: '@hao-nx-toolkit/protobuf',
      include: ['public-api/**'],
      options: { breaking: { policy: { mode: 'enforce' } } },
    },
    {
      plugin: '@hao-nx-toolkit/protobuf',
      include: ['internal-api/**'],
      options: { breaking: { policy: { mode: 'warn' } } },
    },
  ];
  const reportFile = 'scoped-policy.json';
  const result = await breaking(
    { baselineFile: 'reference.binpb', format: 'json', reportFile },
    context,
  );
  expect(result).toEqual({ success: true });
  expect(
    JSON.parse(readFileSync(join(root, reportFile), 'utf8')),
  ).toMatchObject({
    policy: { mode: 'warn' },
    status: 'breaking',
    decision: 'warn',
  });
});

it('warns for native findings in a declared rename using the current contract policy', async () => {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const nxConfig = {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/protobuf',
        options: { breaking: { policy: { mode: 'enforce' } } },
      },
    ],
  };
  writeFileSync(join(root, 'nx.json'), JSON.stringify(nxConfig));
  contract('old-api');
  git('init', '--quiet');
  git('add', 'nx.json', 'old-api');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Record the historical contract',
  );
  const baseline = git('rev-parse', 'HEAD');
  rmSync(join(root, 'old-api'), { recursive: true });
  const current = contract('new-api', {
    baselineFile: 'release.binpb',
    policy: { mode: 'warn' },
  });
  const reportFile = 'governance.json';
  const result = await checkDeletions(
    {
      against: baseline,
      renames: { 'old-api': 'new-api' },
      format: 'json',
      reportFile,
    },
    {
      ...current,
      projectName: 'protobuf-governance',
      nxJsonConfiguration: nxConfig,
    },
  );
  expect(result).toEqual({ success: true });
  expect(
    JSON.parse(readFileSync(join(root, reportFile), 'utf8')),
  ).toMatchObject({
    project: 'protobuf-governance',
    baseline,
    status: 'breaking',
    decision: 'warn',
    success: true,
    findings: [
      {
        project: 'new-api',
        policy: { mode: 'warn' },
        ruleId: 'FIELD_SAME_TYPE',
        classification: 'breaking',
        action: 'warn',
        location: 'new-api:api.proto:4:3',
      },
    ],
  });
});
