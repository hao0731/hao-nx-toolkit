import type { ExecutorContext, ProjectConfiguration } from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import checkDeletions from './check-deletions';

let root: string;
let sha: string;
let error: ReturnType<typeof vi.spyOn>;

function write(path: string, value: unknown) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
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

function context(
  name?: string,
  renames?: Record<string, string>,
  managed = true,
): ExecutorContext {
  const governance: ProjectConfiguration = {
    root: 'openapi-governance',
    targets: {
      'check-deletions': {
        executor: '@hao-nx-toolkit/openapi:check-deletions',
        cache: false,
      },
    },
  };
  const projects: Record<string, ProjectConfiguration> = {
    'openapi-governance': governance,
    ...(name
      ? {
          [name]: {
            root: 'moved/shipping',
            metadata: { openapi: { entry: 'v2.json' } },
            targets: managed
              ? { bundle: { executor: '@hao-nx-toolkit/openapi:bundle' } }
              : {},
          },
        }
      : {}),
  };
  return {
    root,
    cwd: root,
    isVerbose: false,
    projectName: 'openapi-governance',
    nxJsonConfiguration: {
      plugins: [
        {
          plugin: '@hao-nx-toolkit/openapi',
          options: {
            breaking: { against: sha, ...(renames && { renames }) },
          },
        },
      ],
    },
    projectsConfigurations: { version: 2, projects },
    projectGraph: {
      nodes: Object.fromEntries(
        Object.entries(projects).map(([name, data]) => [
          name,
          { name, type: 'lib', data },
        ]),
      ),
      dependencies: {},
    },
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'openapi-governance-'));
  error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  git('init', '-q');
  write('nx.json', { plugins: ['@hao-nx-toolkit/openapi'] });
  write('contracts/shipping/package.json', {
    name: '@team/shipping',
    nx: { metadata: { openapi: { entry: 'openapi.json' } } },
  });
  write('contracts/shipping/openapi.json', {
    openapi: '3.0.3',
    info: { title: 'Shipping', version: '1.0.0' },
    paths: {},
  });
  git('add', '.');
  git('commit', '-qm', 'Register the original OpenAPI contract');
  sha = git('rev-parse', 'HEAD');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

it('reports a removed contract even when only the unrelated new contract and governance remain', async () => {
  rmSync(join(root, 'contracts/shipping'), { recursive: true });
  expect(await checkDeletions({}, context('new-api'))).toEqual({
    success: false,
  });
  expect(error).toHaveBeenCalledWith(
    expect.stringMatching(/removed.*"@team\/shipping"/),
  );
});

it('accepts an explicit rename and rejects a mapping whose source never existed', async () => {
  expect(
    await checkDeletions(
      {},
      context('new-api', { '@team/shipping': 'new-api' }),
    ),
  ).toEqual({ success: true });
  expect(
    await checkDeletions({}, context('new-api', { typo: 'new-api' })),
  ).toEqual({ success: false });
  expect(error).toHaveBeenCalledWith(
    expect.stringContaining('Invalid breaking.renames mapping "typo"'),
  );
});

it('fails when metadata remains on a project excluded from OpenAPI management', async () => {
  expect(
    await checkDeletions({}, context('@team/shipping', undefined, false)),
  ).toEqual({ success: false });
  expect(error).toHaveBeenCalledWith(
    expect.stringMatching(/no longer managed.*"@team\/shipping"/),
  );
});

it('accepts a change of path under the same stable project name', async () => {
  expect(await checkDeletions({}, context('@team/shipping'))).toEqual({
    success: true,
  });
});
