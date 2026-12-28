import type { ExecutorContext } from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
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

function respondWith(output: string, status = 100) {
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
      process.exitCode = ${status};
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

function commitBaseline(...paths: string[]) {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('add', '--', ...paths);
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Record the baseline',
  );
  return git('rev-parse', 'HEAD');
}

function saveRegistration(config: ExecutorContext['nxJsonConfiguration']) {
  writeFileSync(join(root, 'nx.json'), JSON.stringify(config));
}

it('enforces the Git baseline commitment when the current contract requests warnings', async () => {
  const config = { plugins: ['@hao-nx-toolkit/protobuf'] };
  saveRegistration(config);
  const context = contract('public-api', {
    policy: { mode: 'enforce', source: 'current' },
  });
  const against = commitBaseline('nx.json', 'public-api');
  context.nxJsonConfiguration = config;
  const data = context.projectGraph?.nodes['public-api'].data;
  if (!data?.metadata) throw new Error('Missing fixture project metadata.');
  data.metadata.protobuf.breaking = {
    policy: { mode: 'warn', source: 'current' },
  };
  const reportFile = 'baseline-policy.json';
  const result = await breaking(
    { against, policy: { source: 'baseline' }, format: 'json', reportFile },
    context,
  );
  expect(result).toEqual({ success: false });
  expect(
    JSON.parse(readFileSync(join(root, reportFile), 'utf8')),
  ).toMatchObject({
    baseline: against,
    policy: { mode: 'enforce', source: 'baseline' },
    policyOrigin: {
      revision: against,
      project: 'public-api',
      fields: { mode: 'project' },
    },
    status: 'breaking',
    decision: 'fail',
    success: false,
  });
});

it.each([
  {
    status: 'breaking',
    decision: 'warn',
    contents: JSON.stringify(bufFinding),
    exitStatus: 100,
  },
  { status: 'pass', decision: 'pass', contents: '', exitStatus: 0 },
])(
  'shows the historical registration for a renamed package contract with status $status',
  async ({ status, decision, contents, exitStatus }) => {
    respondWith(contents, exitStatus);
    const config = {
      plugins: [
        {
          plugin: '@hao-nx-toolkit/protobuf',
          include: ['old-api/**'],
          options: {
            breaking: { policy: { mode: 'warn', source: 'current' } },
          },
        },
        {
          plugin: '@hao-nx-toolkit/protobuf',
          include: ['new-api/**'],
          options: { breaking: { policy: { mode: 'enforce' } } },
        },
      ],
    };
    saveRegistration(config);
    contract('old-api');
    rmSync(join(root, 'old-api', 'project.json'));
    writeFileSync(
      join(root, 'old-api', 'package.json'),
      JSON.stringify({
        name: 'old-api',
        nx: { metadata: { protobuf: { config: 'buf.yaml' } } },
      }),
    );
    const against = commitBaseline('nx.json', 'old-api');
    rmSync(join(root, 'old-api'), { recursive: true });
    const context = contract('new-api', {
      policy: { mode: 'enforce', source: 'current' },
    });
    const reportFile = 'rename-baseline-policy.json';
    const result = await checkDeletions(
      {
        against,
        policy: { source: 'baseline' },
        renames: { 'old-api': 'new-api' },
        format: 'json',
        reportFile,
      },
      {
        ...context,
        projectName: 'protobuf-governance',
        nxJsonConfiguration: config,
      },
    );
    expect(result).toEqual({ success: true });
    expect(
      JSON.parse(readFileSync(join(root, reportFile), 'utf8')),
    ).toMatchObject({
      baseline: against,
      status,
      decision,
      projectPolicies: [
        {
          project: 'new-api',
          policy: { mode: 'warn', source: 'baseline' },
          policyOrigin: {
            revision: against,
            project: 'old-api',
            fields: { mode: 'workspace' },
          },
        },
      ],
      findings:
        status === 'pass'
          ? []
          : [
              {
                project: 'new-api',
                action: 'warn',
                policy: { mode: 'warn', source: 'baseline' },
                policyOrigin: {
                  revision: against,
                  project: 'old-api',
                  fields: { mode: 'workspace' },
                },
              },
            ],
    });
  },
);

it.each([
  {
    onMissingBaseline: 'skip-new' as const,
    status: 'skipped-new',
    decision: 'pass',
    success: true,
  },
  {
    onMissingBaseline: undefined,
    status: 'error',
    decision: 'fail',
    success: false,
  },
])(
  'records strict defaults for a new contract with outcome $decision',
  async ({ onMissingBaseline, status, decision, success }) => {
    const config = {
      plugins: [
        {
          plugin: '@hao-nx-toolkit/protobuf',
          options: {
            breaking: { policy: { source: 'baseline', mode: 'warn' } },
          },
        },
      ],
    };
    saveRegistration(config);
    const against = commitBaseline('nx.json');
    const context = contract('new-api', { policy: { mode: 'warn' } });
    context.nxJsonConfiguration = config;
    const reportFile = 'new-api.json';
    const result = await breaking(
      { against, onMissingBaseline, format: 'json', reportFile },
      context,
    );
    expect(result).toEqual({ success });
    expect(
      JSON.parse(readFileSync(join(root, reportFile), 'utf8')),
    ).toMatchObject({
      baseline: against,
      status,
      decision,
      success,
      policy: { source: 'baseline', mode: 'enforce' },
      policyOrigin: {
        revision: against,
        fields: { mode: 'default' },
        reason: 'new-project',
      },
    });
  },
);

it.each([
  [
    { baselineFile: 'reference.binpb', policy: { source: 'baseline' } },
    /policy.source=baseline requires a Git baseline/,
  ],
  [
    { against: 'HEAD', policy: { mode: 'warn', source: 'baseline' } },
    /policy.mode.*cannot be overridden.*baseline/,
  ],
] satisfies [Parameters<typeof breaking>[0], RegExp][])(
  'rejects a baseline policy with incompatible invocation options %o',
  async (override, message) => {
    const reportFile = 'configuration-error.json';
    const context = contract('public-api');
    const result = await breaking(
      { ...override, format: 'json', reportFile },
      context,
    );
    expect(result).toEqual({ success: false });
    expect(
      JSON.parse(readFileSync(join(root, reportFile), 'utf8')),
    ).toMatchObject({
      status: 'error',
      decision: 'fail',
      findings: [{ action: 'fail', message: expect.stringMatching(message) }],
    });
  },
);

it.each([
  {
    invalidHistory: 'invalid policy',
    existingMode: 'invalid',
    plugins: ['@hao-nx-toolkit/protobuf'],
    message:
      /Historical project "existing-api".*policy.mode must be enforce or warn/,
  },
  {
    invalidHistory: 'ambiguous registrations',
    existingMode: 'warn',
    plugins: [
      '@hao-nx-toolkit/protobuf',
      { plugin: '@hao-nx-toolkit/protobuf', include: ['existing-api/**'] },
    ],
    message: /Multiple Protobuf plugin registrations match "existing-api"/,
  },
])(
  'fails instead of skipping a new contract with $invalidHistory',
  async ({ existingMode, plugins, message }) => {
    const config = { plugins };
    saveRegistration(config);
    const existing = contract('existing-api', {
      policy: { mode: existingMode },
    });
    const against = commitBaseline('nx.json', 'existing-api');
    const context = contract('new-api');
    context.nxJsonConfiguration = config;
    if (!context.projectGraph || !existing.projectGraph)
      throw new Error('Missing fixture project graph.');
    Object.assign(context.projectGraph.nodes, existing.projectGraph.nodes);
    const reportFile = 'invalid-history.json';
    const result = await breaking(
      {
        against,
        policy: { source: 'baseline' },
        onMissingBaseline: 'skip-new',
        format: 'json',
        reportFile,
      },
      context,
    );
    expect(result).toEqual({ success: false });
    expect(
      JSON.parse(readFileSync(join(root, reportFile), 'utf8')),
    ).toMatchObject({
      baseline: against,
      status: 'error',
      decision: 'fail',
      findings: [
        {
          action: 'fail',
          message: expect.stringMatching(message),
        },
      ],
    });
  },
);

it('uses the same historical identity after a directory move and defaults to enforce', async () => {
  const config = {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/protobuf',
        options: { breaking: { policy: { source: 'current' } } },
      },
    ],
  };
  saveRegistration(config);
  const context = contract('public-api');
  const against = commitBaseline('nx.json', 'public-api');
  renameSync(join(root, 'public-api'), join(root, 'moved-api'));
  const data = context.projectGraph?.nodes['public-api'].data;
  if (!data?.metadata) throw new Error('Missing fixture project metadata.');
  data.root = 'moved-api';
  data.metadata.protobuf.breaking = {
    policy: { source: 'baseline', mode: 'invalid' },
  };
  context.nxJsonConfiguration = config;
  const reportFile = 'moved-api.json';
  const result = await breaking(
    { against, format: 'json', reportFile },
    context,
  );
  expect(result).toEqual({ success: false });
  expect(
    JSON.parse(readFileSync(join(root, reportFile), 'utf8')),
  ).toMatchObject({
    project: 'public-api',
    baseline: against,
    status: 'breaking',
    decision: 'fail',
    policy: { source: 'baseline', mode: 'enforce' },
    policyOrigin: {
      revision: against,
      project: 'public-api',
      fields: { mode: 'default' },
    },
  });
});

it.each([
  {
    failure: 'malformed comparison',
    status: 'error',
    ruleId: 'PROTOBUF_COMPARISON_ERROR',
    message: /invalid breaking diagnostics/,
  },
  {
    failure: 'report write',
    status: 'error',
    ruleId: 'PROTOBUF_COMPARISON_ERROR',
    message: /Cannot overwrite/,
  },
  {
    failure: 'changed Buf settings',
    status: 'review-required',
    ruleId: 'BUF_POLICY_CHANGED',
    message: /Buf lint, breaking, or module include\/exclude settings changed/,
  },
])(
  'keeps $failure fatal with a historical warning policy',
  async ({ failure, status, ruleId, message }) => {
    const config = { plugins: ['@hao-nx-toolkit/protobuf'] };
    saveRegistration(config);
    const context = contract('warn-api', { policy: { mode: 'warn' } });
    context.nxJsonConfiguration = config;
    const against = commitBaseline('nx.json', 'warn-api');
    if (failure === 'malformed comparison') respondWith('{}');
    if (failure === 'changed Buf settings') {
      writeFileSync(
        join(root, 'warn-api', 'buf.yaml'),
        'version: v2\nbreaking:\n  use: [WIRE]\n',
      );
    }
    const reportFile = failure === 'report write' ? 'nx.json' : undefined;
    const output = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const result = await breaking(
        { against, policy: { source: 'baseline' }, format: 'json', reportFile },
        context,
      );
      expect(result).toEqual({ success: false });
      expect(JSON.parse(output.mock.lastCall?.[0])).toMatchObject({
        status,
        decision: 'fail',
        policy: { source: 'baseline', mode: 'warn' },
        policyOrigin: {
          revision: against,
          project: 'warn-api',
          fields: { mode: 'project' },
        },
        findings: expect.arrayContaining([
          expect.objectContaining({
            ruleId,
            action: 'fail',
            message: expect.stringMatching(message),
          }),
        ]),
      });
    } finally {
      output.mockRestore();
    }
  },
);

it.each([
  { mode: 'warn', success: true, status: 'skipped-new' },
  { mode: 'allow', success: false, status: 'error' },
])(
  'validates historical workspace mode $mode when no contracts existed',
  async ({ mode, success, status }) => {
    const registration = { plugin: '@hao-nx-toolkit/protobuf' };
    saveRegistration({
      plugins: [
        { ...registration, options: { breaking: { policy: { mode } } } },
      ],
    });
    const against = commitBaseline('nx.json');
    const context = contract('new-api');
    context.nxJsonConfiguration = { plugins: [registration] };
    saveRegistration(context.nxJsonConfiguration);
    const reportFile = 'empty-history.json';
    const result = await breaking(
      {
        against,
        policy: { source: 'baseline' },
        onMissingBaseline: 'skip-new',
        format: 'json',
        reportFile,
      },
      context,
    );
    expect(result).toEqual({ success });
    const report = JSON.parse(readFileSync(join(root, reportFile), 'utf8'));
    expect(report).toMatchObject({ baseline: against, status, success });
    if (success) {
      expect(report).toMatchObject({
        policy: { source: 'baseline', mode: 'enforce' },
        policyOrigin: { reason: 'new-project', fields: { mode: 'default' } },
      });
    } else {
      expect(report.findings).toEqual([
        expect.objectContaining({
          action: 'fail',
          message: expect.stringMatching(
            /Historical Protobuf plugin .*policy.mode must be enforce or warn/,
          ),
        }),
      ]);
    }
  },
);
