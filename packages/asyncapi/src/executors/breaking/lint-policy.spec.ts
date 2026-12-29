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
import { afterEach, beforeEach, expect, it } from 'vitest';
import checkDeletions from './check-deletions';
import type { Report } from './report';

const plugin = '@hao-nx-toolkit/asyncapi';
const ruleset = 'orders/spectral.yaml';
const reportFile = 'reports/{protocol}/{projectName}.json';
let root: string;
let context: ExecutorContext;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'asyncapi-lint-policy-'));
  const orders = {
    root: 'orders',
    metadata: {
      asyncapi: { entry: 'asyncapi.yaml', ruleset: 'spectral.yaml' },
    },
    targets: { bundle: { executor: plugin + ':bundle' } },
  };
  context = {
    root,
    cwd: root,
    projectName: 'asyncapi-governance',
    targetName: 'check-deletions',
    isVerbose: false,
    nxJsonConfiguration: {},
    projectsConfigurations: { version: 2, projects: { orders } },
    projectGraph: {
      nodes: { orders: { name: 'orders', type: 'lib', data: orders } },
      dependencies: {},
    },
  };
  mkdirSync(join(root, 'orders'));
  writeFileSync(
    join(root, 'orders/project.json'),
    JSON.stringify({ name: 'orders', ...orders }),
  );
  writeFileSync(
    join(root, 'orders/asyncapi.yaml'),
    'asyncapi: 3.0.0\ninfo: { title: Orders, version: 1.0.0 }\nchannels: {}\n',
  );
  writeFileSync(join(root, ruleset), 'extends: "@company/spectral-ruleset"\n');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function git(...args: string[]) {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: root, encoding: 'utf8' },
  ).trim();
}

function commitBaseline(lintPolicyUnverifiable: unknown) {
  writeFileSync(
    join(root, 'nx.json'),
    JSON.stringify({
      plugins: [
        {
          plugin,
          options: {
            breaking: {
              policy: { mode: 'warn', unclassified: 'warn' },
              governance:
                lintPolicyUnverifiable === undefined
                  ? undefined
                  : { lintPolicyUnverifiable },
            },
          },
        },
      ],
    }),
  );
  git('init', '--quiet');
  git('add', 'nx.json', 'orders');
  git('commit', '--quiet', '-m', 'Establish contract baseline');
  return git('rev-parse', 'HEAD');
}

async function run(against: string) {
  const result = await checkDeletions({ against, reportFile }, context);
  const report: Report = JSON.parse(
    readFileSync(
      join(root, 'reports/asyncapi/asyncapi-governance.json'),
      'utf8',
    ),
  );
  return { result, report };
}

it('allows an unchanged but unverifiable ruleset to warn in a Git deletion check', async () => {
  const { result, report } = await run(commitBaseline('warn'));
  expect(report).toMatchObject({
    status: 'review-required',
    decision: 'warn',
    success: true,
    findings: [
      {
        ruleId: 'lint-policy-unverifiable',
        classification: 'review-required',
        severity: 'review-required',
        action: 'warn',
        location: '/projects/orders/ruleset',
        message: expect.stringContaining('cannot be compared'),
      },
    ],
  });
  expect(result).toEqual({ success: true });
});

it('fails on a malformed extension declaration with warning-only handling enabled', async () => {
  writeFileSync(join(root, ruleset), 'extends: [false]\n');
  const { result, report } = await run(commitBaseline('warn'));
  expect(report).toMatchObject({
    status: 'error',
    decision: 'fail',
    success: false,
    findings: [
      {
        ruleId: 'comparison-error',
        action: 'fail',
        message: expect.stringContaining(
          'Invalid Spectral extends entry 1 in "' + ruleset + '"',
        ),
      },
    ],
  });
  expect(result).toEqual({ success: false });
});

it('fails on an unsupported governance action', async () => {
  const { result, report } = await run(commitBaseline('ignore'));
  expect(report).toMatchObject({
    status: 'error',
    decision: 'fail',
    success: false,
    findings: [
      {
        ruleId: 'comparison-error',
        action: 'fail',
        message:
          'Set breaking.governance.lintPolicyUnverifiable to fail or warn.',
      },
    ],
  });
  expect(result).toEqual({ success: false });
});
