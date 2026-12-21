import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createDependencies, createNodesV2 } from '../index';

it('infers ordered AsyncAPI targets with renamed prerequisites and a literal bundle path', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'asyncapi-graph-'));
  try {
    mkdirSync(join(workspaceRoot, 'events'));
    writeFileSync(
      join(workspaceRoot, 'events/events.yaml'),
      'asyncapi: 3.0.0\n',
    );
    const config = 'events/project.json';
    writeFileSync(
      join(workspaceRoot, config),
      JSON.stringify({
        name: 'events',
        metadata: { asyncapi: { entry: 'events.yaml' } },
      }),
    );
    const [result] = await createNodesV2[1](
      [config],
      {
        validateTargetName: 'event-validate',
        lintTargetName: 'event-lint',
        bundleTargetName: 'event-bundle',
        breakingTargetName: 'event-breaking',
        bundleDirectory: 'build output/events',
      },
      { workspaceRoot, nxJsonConfiguration: {} },
    );
    expect(result?.[1].projects?.events.targets).toMatchObject({
      'event-validate': {
        executor: '@hao-nx-toolkit/asyncapi:validate',
        cache: true,
        outputs: [],
      },
      'event-lint': {
        executor: '@hao-nx-toolkit/asyncapi:lint',
        dependsOn: ['event-validate'],
        outputs: [],
      },
      'event-breaking': {
        executor: '@hao-nx-toolkit/asyncapi:breaking',
        dependsOn: ['event-bundle'],
        cache: false,
      },
      'event-bundle': {
        executor: '@hao-nx-toolkit/asyncapi:bundle',
        dependsOn: ['event-lint'],
        options: { output: 'build output/events/events/asyncapi.yaml' },
        outputs: ['{workspaceRoot}/build output/events/events/asyncapi.yaml'],
      },
    });
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('adds a dependency on the project owning a shared payload referenced by a contract', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'asyncapi-references-'));
  try {
    mkdirSync(join(workspaceRoot, 'events'));
    mkdirSync(join(workspaceRoot, 'shared'));
    writeFileSync(
      join(workspaceRoot, 'events/asyncapi.yaml'),
      "asyncapi: 3.0.0\npayload:\n  $ref: '../shared/payload.json'\n",
    );
    writeFileSync(
      join(workspaceRoot, 'shared/payload.json'),
      '{"type":"string"}',
    );
    const projectFile = 'events/project.json';
    const eventProject = {
      name: 'events',
      root: 'events',
      metadata: { asyncapi: { entry: 'asyncapi.yaml' } },
    };
    writeFileSync(
      join(workspaceRoot, projectFile),
      JSON.stringify(eventProject),
    );
    const nxJsonConfiguration = { plugins: ['@hao-nx-toolkit/asyncapi'] };
    const [result] = await createNodesV2[1]([projectFile], undefined, {
      workspaceRoot,
      nxJsonConfiguration,
    });
    const fileMap = {
      projectFileMap: {
        events: [
          { file: projectFile, hash: 'project' },
          { file: 'events/asyncapi.yaml', hash: 'contract' },
        ],
        shared: [{ file: 'shared/payload.json', hash: 'payload' }],
      },
      nonProjectFiles: [],
    };
    const targets = result[1].projects?.events.targets ?? {};
    const context = {
      projects: {
        events: { ...eventProject, targets },
        shared: { root: 'shared' },
      },
      externalNodes: {},
      workspaceRoot,
      nxJsonConfiguration,
      fileMap,
      filesToProcess: fileMap,
    };
    const dependencies = await createDependencies(undefined, context);
    expect(dependencies).toEqual([
      { source: 'events', target: 'shared', type: 'implicit' },
    ]);
    const inferred = targets.bundle.inputs;
    targets.bundle = {
      ...targets.bundle,
      inputs: ['{projectRoot}/project.json'],
    };
    await expect(
      Promise.resolve().then(() => createDependencies(undefined, context)),
    ).rejects.toThrow('events:bundle must retain the inferred AsyncAPI inputs');
    targets.bundle = { ...targets.bundle, inputs: inferred };
    targets.bundle = { ...targets.bundle, dependsOn: [] };
    await expect(
      Promise.resolve().then(() => createDependencies(undefined, context)),
    ).rejects.toThrow('events:bundle must depend on events:lint');
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it.each([
  ['contract identity', { asyncapi: { entry: 'events.yaml' } }],
  [
    'breaking check settings',
    {
      asyncapi: { entry: 'events.yaml' },
      asyncapiBreaking: { onMissingBaseline: 'skip-new' },
    },
  ],
])('publishes %s for a package.json Nx project', async (_field, metadata) => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'asyncapi-package-'));
  try {
    mkdirSync(join(workspaceRoot, 'events'));
    writeFileSync(
      join(workspaceRoot, 'events/events.yaml'),
      'asyncapi: 3.0.0\n',
    );
    const file = 'events/package.json';
    writeFileSync(
      join(workspaceRoot, file),
      JSON.stringify({ name: 'events', nx: { metadata } }),
    );
    const [result] = await createNodesV2[1]([file], undefined, {
      workspaceRoot,
      nxJsonConfiguration: {},
    });
    expect(result?.[1].projects?.events.metadata).toMatchObject(metadata);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
