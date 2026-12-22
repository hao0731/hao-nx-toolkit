import {
  readJsonFile,
  type CustomHasher,
  type ExecutorContext,
  type ProjectGraph,
} from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as governance from '../executors/breaking/check-deletions';

const project = 'contracts';
const target = 'check-deletions';
const executor = '@hao-nx-toolkit/asyncapi:check-deletions';

function projectGraph(cache: boolean, continuous = false): ProjectGraph {
  return {
    nodes: {
      contracts: {
        name: project,
        type: 'lib',
        data: {
          root: 'contracts',
          targets: { [target]: { executor, cache, continuous } },
        },
      },
    },
    dependencies: { contracts: [] },
  };
}

const unsafeTargets = [
  { cache: true, continuous: false },
  { cache: false, continuous: true },
];

it.each(unsafeTargets)(
  'refuses to hash the deletion check with %j',
  async ({ cache, continuous }) => {
    const { executors } = readJsonFile<{
      executors: Record<string, { hasher?: string }>;
    }>(join(__dirname, '../../executors.json'));
    const definition = executors[target];
    const fallback = vi.fn<CustomHasher>().mockResolvedValue({
      value: 'cached',
      details: { command: '', nodes: {} },
    });
    const hasherName = definition.hasher?.split('#')[1];
    const hash = hasherName
      ? (governance[hasherName as keyof typeof governance] as CustomHasher)
      : fallback;
    const task = {
      target: { project, target },
      cache,
      continuous,
    } as Parameters<CustomHasher>[0];
    const context = {
      projectGraph: projectGraph(cache, continuous),
      hasher: { hashTask: fallback },
    } as unknown as Parameters<CustomHasher>[1];

    await expect(async () => hash(task, context)).rejects.toThrow(
      'contracts:check-deletions governance must remain uncached and run to completion',
    );
    expect(fallback).not.toHaveBeenCalled();
  },
);

async function withBaseline(run: (context: ExecutorContext) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'asyncapi-governance-'));
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    const nxJsonConfiguration = {
      plugins: [
        {
          plugin: '@hao-nx-toolkit/asyncapi',
          options: { onGraphError: 'report' },
        },
      ],
    };
    writeFileSync(join(root, 'nx.json'), JSON.stringify(nxJsonConfiguration));
    git('init', '-q');
    git('add', 'nx.json');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'Register plugin',
    );
    await run({
      root,
      cwd: root,
      projectName: project,
      targetName: target,
      projectGraph: projectGraph(false),
      nxJsonConfiguration,
      projectsConfigurations: { version: 2, projects: {} },
      isVerbose: false,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.each(unsafeTargets)(
  'rejects the deletion check with %j before executing it in report mode',
  ({ cache, continuous }) =>
    withBaseline(async (context) => {
      await expect(
        governance.default(
          { against: 'HEAD' },
          { ...context, projectGraph: projectGraph(cache, continuous) },
        ),
      ).rejects.toThrow(
        'contracts:check-deletions governance must remain uncached and run to completion',
      );
    }),
);

it('runs an uncached deletion check against an unchanged enrolled baseline', () =>
  withBaseline(async (context) => {
    await expect(
      governance.default({ against: 'HEAD' }, context),
    ).resolves.toEqual({ success: true });
  }));
