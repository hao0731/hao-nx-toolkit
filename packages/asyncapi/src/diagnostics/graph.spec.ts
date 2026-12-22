import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { ContractDiagnostic } from './graph';
import { createDependencies, createNodesV2 } from '../index';

it('keeps AsyncAPI validation and disables caching for an invalid report-mode entry', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'asyncapi-diagnostics-'));
  try {
    mkdirSync(join(workspaceRoot, 'events'));
    writeFileSync(
      join(workspaceRoot, 'events/project.json'),
      JSON.stringify({
        name: 'events',
        metadata: { asyncapi: { entry: 'api.yaml' } },
      }),
    );
    writeFileSync(join(workspaceRoot, 'events/api.yaml'), 'asyncapi: 2.6.0');
    const nodes = await createNodesV2[1](
      ['events/project.json'],
      { onGraphError: 'report' },
      { workspaceRoot, nxJsonConfiguration: {} },
    );
    expect(nodes).toMatchObject([
      [
        'events/project.json',
        {
          projects: {
            events: {
              targets: {
                validate: {
                  executor: '@hao-nx-toolkit/asyncapi:validate',
                  cache: false,
                },
              },
              metadata: {
                contractDiagnostics: {
                  asyncapi: [
                    {
                      plugin: '@hao-nx-toolkit/asyncapi',
                      project: 'events',
                      file: 'events/api.yaml',
                      code: 'ASYNCAPI_GRAPH_INPUT',
                      message: expect.stringContaining('asyncapi: 3.0.0'),
                    },
                  ],
                },
              },
            },
          },
        },
      ],
    ]);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it('retains a healthy reference edge while another AsyncAPI target violates output isolation', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'asyncapi-report-edges-'));
  try {
    for (const root of ['events', 'broken', 'shared'])
      mkdirSync(join(workspaceRoot, root));
    for (const root of ['events', 'broken']) {
      writeFileSync(
        join(workspaceRoot, root, 'project.json'),
        JSON.stringify({
          name: root,
          metadata: { asyncapi: { entry: 'api.yaml' } },
        }),
      );
      writeFileSync(
        join(workspaceRoot, root, 'api.yaml'),
        'asyncapi: 3.0.0\ncomponents: { schemas: { message: { $ref: ../shared/payload.yaml } } }',
      );
    }
    writeFileSync(join(workspaceRoot, 'shared/payload.yaml'), 'type: string');
    const options = { onGraphError: 'report' };
    const context = { workspaceRoot, nxJsonConfiguration: {} };
    const nodes = Object.assign(
      {},
      ...(
        await createNodesV2[1](
          ['broken/project.json', 'events/project.json'],
          options,
          context,
        )
      ).map(([, result]) => result.projects),
    );
    nodes.broken.targets.bundle.outputs = ['{projectRoot}/api.yaml'];
    const files = {
      projectFileMap: {
        shared: [{ file: 'shared/payload.yaml', hash: 'payload' }],
      },
      nonProjectFiles: [],
    };
    const dependencies = await createDependencies(options, {
      ...context,
      projects: {
        broken: { ...nodes.broken, root: 'broken' },
        events: { ...nodes.events, root: 'events' },
        shared: { root: 'shared' },
      },
      fileMap: files,
      filesToProcess: files,
      externalNodes: {},
    });
    expect(dependencies).toContainEqual({
      source: 'events',
      target: 'shared',
      type: 'implicit',
    });
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it.each([true, false])(
  'retains valid sibling references and reports both missing branches (valid first: %s)',
  async (validFirst) => {
    const workspaceRoot = mkdtempSync(
      join(tmpdir(), 'asyncapi-report-siblings-'),
    );
    try {
      for (const root of ['events', 'shared'])
        mkdirSync(join(workspaceRoot, root));
      writeFileSync(
        join(workspaceRoot, 'events/project.json'),
        JSON.stringify({
          name: 'events',
          metadata: { asyncapi: { entry: 'api.yaml' } },
        }),
      );
      const valid = '  valid: { $ref: ../shared/payload.yaml }';
      const missing = [
        '  first: { $ref: ./missing.yaml }',
        '  second: { $ref: ./absent.yaml }',
        '  malformed: { $ref: ./bad%path.yaml }',
      ];
      writeFileSync(
        join(workspaceRoot, 'events/api.yaml'),
        [
          'asyncapi: 3.0.0',
          'components:',
          ...(validFirst ? [valid, ...missing] : [...missing, valid]),
        ].join('\n'),
      );
      writeFileSync(join(workspaceRoot, 'shared/payload.yaml'), 'type: string');
      const options = { onGraphError: 'report' };
      const context = { workspaceRoot, nxJsonConfiguration: {} };
      const [[, { projects }]] = await createNodesV2[1](
        ['events/project.json'],
        options,
        context,
      );
      const events = projects?.events;
      const fileMap = {
        projectFileMap: {
          events: [{ file: 'events/api.yaml', hash: 'entry' }],
          shared: [{ file: 'shared/payload.yaml', hash: 'payload' }],
        },
        nonProjectFiles: [],
      };
      const dependencies = await createDependencies(options, {
        ...context,
        projects: {
          events: { ...events, root: 'events' },
          shared: { root: 'shared' },
        },
        fileMap,
        filesToProcess: fileMap,
        externalNodes: {},
      });
      expect(dependencies).toContainEqual({
        source: 'events',
        target: 'shared',
        type: 'implicit',
      });
      expect(events?.targets?.bundle).toMatchObject({ cache: false });
      const reports: ContractDiagnostic[] | undefined =
        events?.metadata?.contractDiagnostics?.asyncapi;
      expect(reports?.map(({ message }) => message).sort()).toEqual([
        'Invalid percent encoding in reference "./bad%path.yaml" in "events/api.yaml".',
        'Missing AsyncAPI document "events/absent.yaml".',
        'Missing AsyncAPI document "events/missing.yaml".',
      ]);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  },
);
