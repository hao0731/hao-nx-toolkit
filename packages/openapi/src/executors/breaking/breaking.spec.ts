import type {
  ExecutorContext,
  ProjectConfiguration,
  TargetConfiguration,
} from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareOpenApi } from '../../tools/oasdiff';
import breaking from './breaking';
import type { BreakingExecutorSchema } from './schema';

vi.mock('../../tools/oasdiff', () => ({
  compareOpenApi: vi.fn(),
  getOasdiffVersion: () => '1.46.0',
}));
const compare = vi.mocked(compareOpenApi);

const name = 'shipping-api';
const projectRoot = 'contracts/shipping';
const bundleOutput = 'out/shipping-api/openapi.json';
const before = 'archives/v1.json';
const operationId = 'quote';
const path = '/shipping/quotes';
const oldDocument = document(['postalCode']);
const newDocument = document(['postalCode', 'deliveryMethod']);

function document(required: string[]) {
  return JSON.stringify({
    openapi: '3.0.3',
    info: { title: 'Shipping', version: '1.0.0' },
    paths: {
      [path]: {
        post: {
          operationId,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required,
                  properties: {
                    postalCode: { type: 'string' },
                    deliveryMethod: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'OK' } },
        },
      },
    },
  });
}

let root: string;
function write(path: string, contents: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), contents);
}

function read(path: string) {
  return JSON.parse(readFileSync(join(root, path), 'utf8'));
}

function git(...args: string[]) {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=OpenAPI tests',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

function registerCore(options = {}) {
  write(
    'nx.json',
    JSON.stringify({
      plugins: [{ plugin: '@hao-nx-toolkit/openapi', options }],
    }),
  );
}

function declareContract(root: string, name: string, entry = 'openapi.json') {
  write(root + '/redocly.yaml', '{}');
  write(
    root + '/project.json',
    JSON.stringify({
      name,
      metadata: { openapi: { entry } },
    }),
  );
}

function commit() {
  git('add', 'nx.json', projectRoot);
  git('commit', '-qm', 'Save fixture');
  return git('rev-parse', 'HEAD');
}

function installFixtureRedocly() {
  write(
    'node_modules/@redocly/cli/package.json',
    JSON.stringify({
      version: '2.97.0',
      bin: { redocly: 'cli.cjs' },
    }),
  );
  write(
    'node_modules/@redocly/cli/cli.cjs',
    `
    const fs = require('node:fs');
    const [command, entry, , , , output] = process.argv.slice(2);
    if (command !== 'bundle' || !output) process.exit(2);
    fs.copyFileSync(entry, output);
  `,
  );
}

function context(
  project?: BreakingExecutorSchema,
  workspace?: BreakingExecutorSchema,
): ExecutorContext {
  const targets: Record<string, TargetConfiguration> = {
    assemble: {
      executor: '@hao-nx-toolkit/openapi:bundle',
      outputs: ['{workspaceRoot}/' + bundleOutput],
    },
    compatibility: {
      executor: '@hao-nx-toolkit/openapi:breaking',
      dependsOn: ['assemble'],
      cache: false,
    },
  };
  const data: ProjectConfiguration = {
    root: projectRoot,
    projectType: 'library',
    metadata: {
      openapi: { entry: 'openapi.json', ...(project && { breaking: project }) },
    },
    targets,
  };
  return {
    root,
    cwd: root,
    isVerbose: false,
    projectName: name,
    targetName: 'compatibility',
    nxJsonConfiguration: {
      plugins: [
        {
          plugin: '@hao-nx-toolkit/openapi',
          options: {
            breakingTargetName: 'compatibility',
            bundleTargetName: 'assemble',
            ...(workspace && { breaking: workspace }),
          },
        },
      ],
    },
    projectsConfigurations: { version: 2, projects: { [name]: data } },
    projectGraph: {
      nodes: { [name]: { name, type: 'lib', data } },
      dependencies: { [name]: [] },
    },
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'openapi-breaking-'));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  compare.mockReset();
  write(before, oldDocument);
  write(bundleOutput, newDocument);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('breaking executor', () => {
  it('retains a native breaking change while project policy allows it with a warning', async () => {
    git('init', '-q');
    registerCore();
    installFixtureRedocly();
    declareContract(projectRoot, name);
    write(projectRoot + '/openapi.json', oldDocument);
    const sha = commit();
    compare.mockReturnValue({
      status: 'breaking',
      stderr: '',
      changes: [
        {
          id: 'request-property-became-required',
          text: 'the request property `deliveryMethod` became required',
          level: 3,
          operation: 'POST',
          operationId,
          path,
        },
      ],
    });
    const cli = {
      against: sha,
      format: 'json',
      reportFile: 'report.json',
    } as const;
    const base = {
      protocol: 'openapi',
      engine: { name: 'oasdiff', version: '1.46.0' },
      baseline: { kind: 'git', sha },
      status: 'breaking',
      result: 'breaking',
    };
    const finding = {
      classification: 'breaking',
      severity: 'error',
      ruleId: 'request-property-became-required',
      location: 'POST /shipping/quotes',
      message: expect.stringContaining('deliveryMethod'),
    };

    expect(await breaking(cli, context())).toEqual({ success: false });
    expect(read('report.json')).toMatchObject({
      ...base,
      policy: { mode: 'enforce' },
      decision: 'fail',
      success: false,
      findings: [{ ...finding, action: 'fail' }],
    });
    expect(await breaking(cli, context({ policy: { mode: 'warn' } }))).toEqual({
      success: true,
    });
    expect(read('report.json')).toMatchObject({
      ...base,
      policy: { mode: 'warn' },
      decision: 'warn',
      success: true,
      findings: [{ ...finding, action: 'warn' }],
    });
  });

  it('enforces the tracked baseline policy when the project now requests warnings', async () => {
    git('init', '-q');
    registerCore({ breaking: { policy: { mode: 'enforce' } } });
    installFixtureRedocly();
    declareContract(projectRoot, name);
    write(projectRoot + '/openapi.json', oldDocument);
    const sha = commit();
    compare.mockReturnValue({
      status: 'breaking',
      stderr: '',
      changes: [
        {
          id: 'new-required-request-property',
          level: 3,
          text: 'deliveryMethod became required',
        },
      ],
    });

    const result = await breaking(
      {
        against: sha,
        policy: { source: 'baseline' },
        format: 'json',
        reportFile: 'report.json',
      },
      context({ policy: { source: 'current', mode: 'warn' } }),
    );

    expect(result).toEqual({ success: false });
    expect(read('report.json')).toMatchObject({
      status: 'breaking',
      decision: 'fail',
      success: false,
      baseline: { sha },
      policy: { source: 'baseline', mode: 'enforce' },
      policyOrigin: {
        revision: sha,
        project: name,
        fields: { mode: 'workspace' },
      },
    });
  });

  it('starts enforcing after the release revision becomes the selected baseline', async () => {
    git('init', '-q');
    installFixtureRedocly();
    declareContract(projectRoot, name);
    write(projectRoot + '/openapi.json', oldDocument);
    registerCore({ breaking: { policy: { mode: 'warn' } } });
    const preRelease = commit();
    registerCore({ breaking: { policy: { mode: 'enforce' } } });
    const release = commit();
    compare.mockReturnValue({
      status: 'breaking',
      stderr: '',
      changes: [
        {
          id: 'new-required-request-property',
          level: 3,
          text: 'deliveryMethod became required',
        },
      ],
    });
    const cli = {
      policy: { source: 'baseline' },
      format: 'json',
      reportFile: 'report.json',
    } as const;
    expect(
      await breaking(
        { ...cli, against: preRelease },
        context({ policy: { mode: 'enforce' } }),
      ),
    ).toEqual({ success: true });
    expect(read('report.json')).toMatchObject({
      baseline: { sha: preRelease },
      policy: { mode: 'warn', source: 'baseline' },
      status: 'breaking',
      decision: 'warn',
    });
    expect(
      await breaking(
        { ...cli, against: release },
        context({ policy: { mode: 'warn' } }),
      ),
    ).toEqual({ success: false });
    expect(read('report.json')).toMatchObject({
      baseline: { sha: release },
      policy: { mode: 'enforce', source: 'baseline' },
      status: 'breaking',
      decision: 'fail',
    });
  });

  it('rejects an invocation that tries to read baseline policy from a standalone artifact', async () => {
    await expect(
      breaking(
        { baselineFile: before, policy: { source: 'baseline' } },
        context(),
      ),
    ).rejects.toThrow(
      /policy.source=baseline requires a Git baseline.*against/,
    );
    expect(compare).not.toHaveBeenCalled();
  });

  it('rejects an invocation mode override when workspace settings select baseline policy', async () => {
    await expect(
      breaking(
        { against: 'main', policy: { mode: 'warn' } },
        context(undefined, { policy: { source: 'baseline' } }),
      ),
    ).rejects.toThrow(/policy.mode.*policy.source=baseline/);
    expect(compare).not.toHaveBeenCalled();
  });

  it('uses the project-native severity override and retains its warning at both thresholds', async () => {
    const severity = 'policy/levels.txt';
    const rule = 'request-property-became-required';
    write(`${projectRoot}/${severity}`, `${rule} warn\n`);
    write(severity, `${rule} err\n`);
    compare.mockImplementation(({ severityLevels, failOn }) => {
      const level =
        severityLevels &&
        readFileSync(severityLevels, 'utf8') === `${rule} warn\n`
          ? 2
          : 3;
      return {
        status: level === 3 || failOn === 'warning' ? 'breaking' : 'pass',
        changes: [{ id: rule, level, text: 'deliveryMethod became required' }],
        stderr: '',
      };
    });
    const executorContext = context(
      { severityLevels: severity },
      { severityLevels: severity },
    );
    const cli = {
      baselineFile: before,
      format: 'json',
      reportFile: 'report.json',
    } as const;
    expect(
      await breaking({ ...cli, failOn: 'error' }, executorContext),
    ).toEqual({
      success: true,
    });
    expect(read('report.json')).toMatchObject({
      status: 'pass',
      decision: 'warn',
      findings: [{ severity: 'warning', ruleId: rule, action: 'warn' }],
    });
    expect(
      await breaking({ ...cli, failOn: 'warning' }, executorContext),
    ).toEqual({
      success: false,
    });
    expect(read('report.json')).toMatchObject({
      status: 'breaking',
      decision: 'fail',
      findings: [{ severity: 'warning', ruleId: rule, action: 'fail' }],
    });
  });

  it('reports a verified new contract as skipped-new when the registered baseline inventory is empty', async () => {
    git('init', '-q');
    registerCore({ breaking: { policy: { mode: 'warn' } } });
    git('add', 'nx.json');
    git('commit', '-qm', 'Register Core before adopting the first contract');
    const sha = git('rev-parse', 'HEAD');

    const cli = {
      against: sha,
      format: 'json',
      reportFile: 'report.json',
    } as const;
    const executorContext = context({
      policy: { mode: 'warn', source: 'baseline' },
    });
    expect(await breaking(cli, executorContext)).toEqual({ success: false });
    expect(read('report.json')).toMatchObject({
      status: 'error',
      summary: expect.stringContaining('No historical OpenAPI contract'),
    });
    expect(
      await breaking(
        { ...cli, onMissingBaseline: 'skip-new' },
        executorContext,
      ),
    ).toEqual({ success: true });
    expect(read('report.json')).toMatchObject({
      baseline: { kind: 'git', sha },
      result: 'skipped-new',
      status: 'skipped-new',
      decision: 'pass',
      success: true,
      policy: { source: 'baseline', mode: 'enforce' },
      policyOrigin: {
        revision: sha,
        fields: { mode: 'default' },
        reason: 'new-project',
      },
      changes: [],
    });
    expect(compare).not.toHaveBeenCalled();
  });

  it.each([
    [
      'invalid policy',
      JSON.stringify({
        plugins: [
          {
            plugin: '@hao-nx-toolkit/openapi',
            options: { breaking: { policy: { mode: 'allow' } } },
          },
        ],
      }),
      /policy.mode/,
    ],
    ['unreadable inventory', '{ invalid JSON', /Invalid JSON/],
    [
      'ambiguous registration',
      JSON.stringify({
        plugins: ['@hao-nx-toolkit/openapi', '@hao-nx-toolkit/openapi'],
      }),
      /multiple .* plugin registrations/,
    ],
    [
      'unexplained removal',
      JSON.stringify({ plugins: ['@hao-nx-toolkit/openapi'] }),
      /historical OpenAPI contracts disappeared: old-api/,
    ],
  ] as const)(
    'fails skip-new in baseline mode with %s',
    async (_, nxJson, diagnostic) => {
      git('init', '-q');
      write('nx.json', nxJson);
      declareContract(projectRoot, 'old-api');
      write(projectRoot + '/openapi.json', oldDocument);
      const against = commit();
      expect(
        await breaking(
          {
            against,
            policy: { source: 'baseline' },
            onMissingBaseline: 'skip-new',
            format: 'json',
            reportFile: 'report.json',
          },
          context({ policy: { mode: 'warn' } }),
        ),
      ).toEqual({ success: false });
      expect(read('report.json')).toMatchObject({
        baseline: { sha: against },
        policy: { source: 'baseline' },
        status: 'error',
        decision: 'fail',
        summary: expect.stringMatching(diagnostic),
      });
      expect(read('report.json').policy).not.toHaveProperty('mode');
    },
  );

  it('compares a moved contract with the historical entry of the same project name', async () => {
    git('init', '-q');
    registerCore();
    installFixtureRedocly();
    const entry = 'previous/shipping/api.json';
    declareContract('previous/shipping', name, 'api.json');
    write(entry, oldDocument);
    git('add', 'nx.json', 'previous');
    git('commit', '-qm', 'Register the contract at its original location');
    compare.mockImplementation(({ baseline }) => {
      expect(readFileSync(baseline, 'utf8')).toBe(oldDocument);
      return { status: 'pass', changes: [], stderr: '' };
    });

    expect(
      await breaking(
        {
          against: 'HEAD',
          policy: { source: 'baseline' },
          format: 'json',
          reportFile: 'report.json',
        },
        context(),
      ),
    ).toEqual({ success: true });
    expect(read('report.json')).toMatchObject({
      baseline: { kind: 'git', entry },
      result: 'pass',
      policy: { source: 'baseline', mode: 'enforce' },
      policyOrigin: {
        revision: git('rev-parse', 'HEAD'),
        project: name,
        fields: { mode: 'default' },
      },
    });
  });

  it('rejects historical transformations even when baselineEntry explicitly selects the registered contract', async () => {
    git('init', '-q');
    registerCore();
    installFixtureRedocly();
    const entry = 'previous/shipping/api.json';
    write(
      'previous/shipping/project.json',
      JSON.stringify({
        name,
        metadata: {
          openapi: { entry: 'api.json', redoclyConfig: 'rules/custom.yaml' },
        },
      }),
    );
    write(
      'previous/shipping/rules/custom.yaml',
      'decorators:\n  remove-x-internal: on\n',
    );
    write(entry, oldDocument);
    git('add', 'nx.json', 'previous');
    git('commit', '-qm', 'Register historical custom Redocly configuration');
    compare.mockReturnValue({ status: 'pass', changes: [], stderr: '' });

    expect(
      await breaking(
        {
          against: 'HEAD',
          baselineEntry: entry,
          format: 'json',
          reportFile: 'report.json',
        },
        context(),
      ),
    ).toEqual({ success: false });
    expect(read('report.json')).toMatchObject({
      baseline: { kind: 'git', entry },
      result: 'error',
      error: { phase: 'baseline' },
      summary: expect.stringMatching(
        /rules\/custom\.yaml.*decorators.*trusted baselineFile/s,
      ),
    });
    expect(compare).not.toHaveBeenCalled();
  });

  it.each([undefined, '{}'])(
    'accepts an explicit entry from before Core adoption (Nx config: %s)',
    async (nxConfig) => {
      git('init', '-q');
      installFixtureRedocly();
      const entry = 'legacy/api.json';
      write(entry, oldDocument);
      if (nxConfig !== undefined) {
        write('nx.json', nxConfig);
        git('add', 'nx.json');
      }
      git('add', entry);
      git('commit', '-qm', 'Record API before Core adoption');
      compare.mockImplementation(({ baseline }) => {
        expect(readFileSync(baseline, 'utf8')).toBe(oldDocument);
        return { status: 'pass', changes: [], stderr: '' };
      });
      expect(
        await breaking(
          {
            against: 'HEAD',
            baselineEntry: entry,
            reportFile: 'report.json',
            format: 'json',
          },
          context(),
        ),
      ).toEqual({ success: true });
      expect(read('report.json')).toMatchObject({
        baseline: { kind: 'git', entry },
        result: 'pass',
      });
    },
  );

  it("applies its predecessor's package.json policy to a renamed contract", async () => {
    git('init', '-q');
    registerCore({ breaking: { policy: { mode: 'enforce' } } });
    installFixtureRedocly();
    const entry = 'old-contract/spec.json';
    write('old-contract/redocly.yaml', '{}');
    write(
      'old-contract/package.json',
      JSON.stringify({
        name: 'shipping-v1',
        nx: {
          metadata: {
            openapi: {
              entry: 'spec.json',
              breaking: { policy: { source: 'current', mode: 'warn' } },
            },
          },
        },
      }),
    );
    write(entry, oldDocument);
    git('add', 'nx.json', 'old-contract');
    git('commit', '-qm', 'Record the pre-rename contract');
    compare.mockImplementation(({ baseline, revision }) => {
      expect(readFileSync(baseline, 'utf8')).toBe(oldDocument);
      expect(readFileSync(revision, 'utf8')).toBe(newDocument);
      return {
        status: 'breaking',
        changes: [
          {
            id: 'new-required-request-property',
            level: 3,
            text: 'deliveryMethod became required',
          },
        ],
        stderr: '',
      };
    });

    expect(
      await breaking(
        {
          against: 'HEAD',
          policy: { source: 'baseline' },
          onMissingBaseline: 'skip-new',
          format: 'json',
          reportFile: 'report.json',
        },
        context(undefined, { renames: { 'shipping-v1': name } }),
      ),
    ).toEqual({ success: true });
    expect(read('report.json')).toMatchObject({
      baseline: { kind: 'git', entry },
      result: 'breaking',
      project: name,
      policy: { source: 'baseline', mode: 'warn' },
      policyOrigin: {
        revision: git('rev-parse', 'HEAD'),
        project: 'shipping-v1',
        fields: { mode: 'project' },
      },
      decision: 'warn',
      changes: [{ rule: 'new-required-request-property' }],
    });
  });

  it('resolves each invocation against the current Git ref and honors CLI source precedence', async () => {
    git('init', '-q');
    installFixtureRedocly();
    registerCore();
    declareContract(projectRoot, name);
    const entry = projectRoot + '/openapi.json';
    write(entry, oldDocument);
    const old = commit();
    git('branch', 'comparison-base', old);
    write(entry, newDocument);
    const head = commit();
    const workspaceStatus = git('status', '--porcelain');
    compare.mockImplementation(({ baseline, revision, failOn }) => {
      expect(failOn).toBe('warning');
      const same =
        readFileSync(baseline, 'utf8') === readFileSync(revision, 'utf8');
      return same
        ? { status: 'pass', changes: [], stderr: '' }
        : {
            status: 'breaking',
            changes: [
              {
                id: 'request-property-became-required',
                level: 3,
                text: 'deliveryMethod became required',
              },
            ],
            stderr: '',
          };
    });
    const cli = {
      against: 'comparison-base',
      format: 'json',
      reportFile: 'out/report.json',
    } as const;
    const executorContext = context(
      { failOn: 'warning' },
      { baselineFile: 'unused.json', failOn: 'error' },
    );
    expect(await breaking(cli, executorContext)).toEqual({ success: false });
    expect(read('out/report.json')).toMatchObject({
      result: 'breaking',
      baseline: { kind: 'git', sha: old, entry },
    });
    git('branch', '-f', 'comparison-base', head);
    expect(await breaking(cli, executorContext)).toEqual({ success: true });
    expect(read('out/report.json')).toMatchObject({
      result: 'pass',
      baseline: { kind: 'git', sha: head, entry },
      changes: [],
    });
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(git('status', '--porcelain')).toBe(workspaceStatus);
  });
  it('reports baseline failures separately from oasdiff failures, even with skip-new', async () => {
    git('init', '-q');
    const reportFile = 'report.json';
    const cli = {
      reportFile,
      format: 'json',
      onMissingBaseline: 'skip-new',
      policy: { source: 'baseline' },
    } as const;
    expect(
      await breaking({ ...cli, against: 'missing-ref' }, context()),
    ).toEqual({ success: false });
    expect(read(reportFile)).toMatchObject({
      result: 'error',
      error: { phase: 'baseline' },
      summary: expect.stringMatching(/missing-ref.*git fetch/),
    });
    expect(compare).not.toHaveBeenCalled();

    registerCore({ breaking: { policy: { mode: 'warn' } } });
    installFixtureRedocly();
    declareContract(projectRoot, name);
    write(projectRoot + '/openapi.json', oldDocument);
    const against = commit();
    compare.mockImplementation(() => {
      throw new Error('oasdiff failed (exit 102).');
    });
    expect(await breaking({ ...cli, against }, context())).toEqual({
      success: false,
    });
    expect(read(reportFile)).toMatchObject({
      result: 'error',
      error: { phase: 'comparison' },
      policy: { source: 'baseline', mode: 'warn' },
      decision: 'fail',
      summary: expect.stringContaining('oasdiff failed (exit 102)'),
    });
  });

  it('expands report paths by protocol and project name', async () => {
    compare.mockReturnValue({ status: 'pass', changes: [], stderr: '' });
    expect(
      await breaking(
        {
          baselineFile: before,
          format: 'json',
          reportFile: 'reports/{protocol}/{projectName}.json',
        },
        context(),
      ),
    ).toEqual({ success: true });
    expect(readdirSync(join(root, 'reports'))).toEqual(['openapi']);
    expect(read('reports/openapi/shipping-api.json')).toMatchObject({
      protocol: 'openapi',
      project: 'shipping-api',
      baseline: { kind: 'file', file: before },
      decision: 'pass',
      status: 'pass',
      success: true,
    });
  });

  it('keeps separate reports for two breaking tasks sharing one CLI report path', async () => {
    compare.mockReturnValue({ status: 'pass', changes: [], stderr: '' });
    const first = context();
    const secondName = '@team/shipping';
    const second = { ...first, projectName: secondName };
    const firstNode = first.projectGraph.nodes[name];
    first.projectGraph.nodes[secondName] = { ...firstNode, name: secondName };
    const task = (project: string) => ({
      id: `${project}:compatibility`,
      target: { project, target: 'compatibility' },
      projectRoot,
      outputs: [],
      cache: false,
      overrides: {},
    });
    const tasks = [task(name), task(secondName)];
    first.taskGraph = second.taskGraph = {
      roots: tasks.map(({ id }) => id),
      tasks: Object.fromEntries(tasks.map((value) => [value.id, value])),
      dependencies: Object.fromEntries(tasks.map(({ id }) => [id, []])),
      continuousDependencies: {},
    };
    const cli = {
      baselineFile: before,
      format: 'json',
      reportFile: 'reports/check.json',
    } as const;
    expect(await breaking(cli, first)).toEqual({ success: true });
    expect(await breaking(cli, second)).toEqual({ success: true });
    const reports = readdirSync(join(root, 'reports'));
    expect(reports).toHaveLength(2);
    expect(
      reports.map((file) => read('reports/' + file).project).sort(),
    ).toEqual([secondName, name].sort());
  });

  it('reports warned changes and fails if the requested report would overwrite another protocol', async () => {
    git('init', '-q');
    registerCore({ breaking: { policy: { mode: 'warn' } } });
    installFixtureRedocly();
    declareContract(projectRoot, name);
    write(projectRoot + '/openapi.json', oldDocument);
    const against = commit();
    compare.mockReturnValue({
      status: 'breaking',
      stderr: '',
      changes: [
        {
          id: 'request-property-became-required',
          text: 'the request property `deliveryMethod` became required',
          level: 3,
          operation: 'POST',
          operationId,
          path,
        },
      ],
    });
    const reportFile = 'reports/shared.json';
    const foreignReport = {
      protocol: 'asyncapi',
      version: 1,
      project: name,
      result: 'pass',
      changes: [],
    };
    write(reportFile, JSON.stringify(foreignReport));
    expect(
      await breaking(
        { against, format: 'json', reportFile, policy: { source: 'baseline' } },
        context(),
      ),
    ).toEqual({ success: false });
    expect(read(reportFile)).toEqual(foreignReport);

    const diagnostic = expect.stringMatching(
      /Cannot save OpenAPI reportFile "reports\/shared\.json": .*already exists/,
    );
    expect(console.error).toHaveBeenCalledWith(diagnostic);
    expect(vi.mocked(console.log).mock.calls).toHaveLength(1);
    expect(JSON.parse(vi.mocked(console.log).mock.calls[0][0])).toMatchObject({
      protocol: 'openapi',
      project: name,
      policy: { mode: 'warn', source: 'baseline' },
      status: 'error',
      result: 'error',
      decision: 'fail',
      success: false,
      findings: [
        {
          classification: 'breaking',
          action: 'warn',
          location: 'POST /shipping/quotes',
          message: expect.stringContaining('deliveryMethod'),
          ruleId: 'request-property-became-required',
          operationId,
          severity: 'error',
        },
        {
          classification: 'error',
          action: 'fail',
          location: reportFile,
          message: diagnostic,
        },
      ],
    });
  });

  it('leaves an existing artifact untouched if accidentally selected as the report file', async () => {
    compare.mockReturnValue({ status: 'pass', changes: [], stderr: '' });
    expect(
      await breaking({ baselineFile: before, reportFile: before }, context()),
    ).toEqual({ success: false });
    expect(readFileSync(join(root, before), 'utf8')).toBe(oldDocument);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringMatching(/reportFile.*already exists/),
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(
        'report error (fail). Cannot save OpenAPI reportFile',
      ),
    );
  });

  it.each([
    ['openapi: [', /valid OpenAPI baselineFile/],
    [
      JSON.stringify({
        openapi: '3.0.3',
        info: { title: 'Shipping', version: '1.0.0' },
        paths: { '/quotes': { $ref: './missing.yaml' } },
      }),
      /external reference|self-contained/i,
    ],
  ] as const)(
    'rejects invalid archived baseline %s before invoking oasdiff',
    async (contents, message) => {
      write(before, contents);
      const reportFile = 'report.json';
      expect(
        await breaking(
          {
            baselineFile: before,
            format: 'json',
            reportFile,
            onMissingBaseline: 'skip-new',
          },
          context(),
        ),
      ).toEqual({ success: false });
      expect(read(reportFile)).toMatchObject({
        result: 'error',
        error: { phase: 'baseline' },
        summary: expect.stringMatching(message),
      });
      expect(compare).not.toHaveBeenCalled();
    },
  );

  it('fails on a newly required field and saves a report identifying old and new bundles', async () => {
    compare.mockImplementation(({ baseline, revision }) => {
      expect(readFileSync(baseline, 'utf8')).toBe(oldDocument);
      expect(readFileSync(revision, 'utf8')).toBe(newDocument);
      return {
        status: 'breaking',
        stderr: '',
        changes: [
          {
            id: 'request-property-became-required',
            text: 'the request property `deliveryMethod` became required',
            level: 3,
            operation: 'POST',
            operationId,
            path,
            section: 'paths',
            fingerprint: '422a6c4801c9',
            revisionSource: {
              file: join(root, bundleOutput),
              line: 1,
              column: 278,
              endLine: 1,
              endColumn: 414,
            },
          },
        ],
      };
    });
    expect(
      await breaking(
        { baselineFile: before, format: 'json', reportFile: 'report.json' },
        context(),
      ),
    ).toEqual({ success: false });
    const report = read('report.json');
    expect(report).toMatchObject({
      project: name,
      baseline: {
        kind: 'file',
        file: before,
        sha256: createHash('sha256').update(oldDocument).digest('hex'),
      },
      revision: {
        file: bundleOutput,
        sha256: createHash('sha256').update(newDocument).digest('hex'),
      },
      failOn: 'error',
      result: 'breaking',
      findings: [
        {
          section: 'paths',
          fingerprint: '422a6c4801c9',
          revisionSource: { line: 1, column: 278, endLine: 1, endColumn: 414 },
        },
      ],
      changes: [
        {
          severity: 'error',
          operation: 'POST',
          operationId,
          path,
          rule: 'request-property-became-required',
          summary: expect.stringContaining('deliveryMethod'),
        },
      ],
    });
    expect(report.findings[0].revisionSource).not.toHaveProperty('file');
  });
});
