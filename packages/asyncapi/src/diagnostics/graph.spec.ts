import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { ContractDiagnostic } from './graph';
import { createDependencies, createMetadata, createNodesV2 } from '../index';

it.each([
  ['asyncapi: 2.6.0', 'asyncapi: 3.0.0'],
  ['asyncapi: 3.0.0\ncomponents: *missing', 'Unresolved alias'],
  [
    'asyncapi: 3.0.0\nx-value: &item test\nx-list: [' +
      Array(105).fill('*item').join(', ') +
      ']',
    'Reduce the number of YAML aliases',
  ],
])(
  'keeps AsyncAPI validation and disables caching for an invalid report-mode entry (%s)',
  async (source, message) => {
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
      writeFileSync(join(workspaceRoot, 'events/api.yaml'), source);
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
                        message: expect.stringContaining(message),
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
  },
);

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

it.each([
  ['outputDirectory', 123],
  ['outputDirectory', null],
  ['modelProject', ['models']],
  ['contract', ['events']],
])(
  'reports an invalid AsyncAPI %s while preserving a valid generated project',
  async (field, value) => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'asyncapi-field-types-'));
    try {
      const template = 'templates/generator';
      mkdirSync(join(workspaceRoot, template), { recursive: true });
      writeFileSync(
        join(workspaceRoot, template, 'template.cjs'),
        'module.exports = () => ({})',
      );
      writeFileSync(
        join(workspaceRoot, template, 'parameters.schema.json'),
        '{"type":"object","properties":{},"additionalProperties":false}',
      );
      const manifest = {
        mode: 'template',
        template,
        contract: 'events',
        modelProject: 'models',
        outputDirectory: 'generated',
      };
      for (const [project, settings] of [
        ['broken', { ...manifest, [field]: value }],
        [
          'models',
          { ...manifest, mode: 'models', language: 'go', package: 'models' },
        ],
      ] as const) {
        mkdirSync(join(workspaceRoot, project));
        writeFileSync(
          join(workspaceRoot, project, 'project.json'),
          JSON.stringify({ name: project }),
        );
        writeFileSync(
          join(workspaceRoot, project, 'asyncapi.codegen.json'),
          JSON.stringify(settings),
        );
      }
      const files = [
        'broken/project.json',
        'broken/asyncapi.codegen.json',
        'models/project.json',
        'models/asyncapi.codegen.json',
      ];
      const context = { workspaceRoot, nxJsonConfiguration: {} };
      const results = await createNodesV2[1](
        files,
        { onGraphError: 'report' },
        context,
      );
      const projects = Object.assign(
        {},
        ...results.map(([, result]) => result.projects),
      );
      expect(projects.broken?.metadata?.contractDiagnostics?.asyncapi).toEqual([
        {
          plugin: '@hao-nx-toolkit/asyncapi',
          project: 'broken',
          file: 'broken/asyncapi.codegen.json',
          code: 'ASYNCAPI_GRAPH_MANIFEST',
          message: expect.stringContaining(field),
        },
      ]);
      expect(projects.models.targets.codegen).toMatchObject({
        executor: '@hao-nx-toolkit/asyncapi:codegen',
      });
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  },
);

it('protects a peer bundle despite an authored lint collision on a referencing contract', async () => {
  const workspaceRoot = mkdtempSync(
    join(tmpdir(), 'asyncapi-report-collision-'),
  );
  try {
    const peerOutput = 'dist/contracts/asyncapi/peer/asyncapi.yaml';
    const fixtures = {
      events: {
        entry: [
          'asyncapi: 3.0.0',
          'components:',
          '  missing: { $ref: ./missing.yaml }',
          '  bundle: { $ref: ../' + peerOutput + ' }',
        ].join('\n'),
        targets: { lint: { command: 'echo authored' } },
      },
      peer: { entry: 'asyncapi: 3.0.0', targets: {} },
    };
    for (const [root, { entry, targets }] of Object.entries(fixtures)) {
      mkdirSync(join(workspaceRoot, root));
      writeFileSync(join(workspaceRoot, root, 'api.yaml'), entry);
      writeFileSync(
        join(workspaceRoot, root, 'project.json'),
        JSON.stringify({
          name: root,
          metadata: { asyncapi: { entry: 'api.yaml' } },
          targets,
        }),
      );
    }
    const options = { onGraphError: 'report' };
    const context = { workspaceRoot, nxJsonConfiguration: {} };
    const nodes = Object.assign(
      {},
      ...(
        await createNodesV2[1](
          ['events/project.json', 'peer/project.json'],
          options,
          context,
        )
      ).map(([, result]) => result.projects),
    );
    const fileMap = { projectFileMap: {}, nonProjectFiles: [] };
    await createDependencies(options, {
      ...context,
      projects: {
        events: { ...nodes.events, root: 'events' },
        peer: { ...nodes.peer, root: 'peer' },
      },
      fileMap,
      filesToProcess: fileMap,
      externalNodes: {},
    });
    const md = createMetadata(
      { nodes: {}, dependencies: {} },
      options,
      context,
    );
    expect(nodes.events.metadata.contractDiagnostics.asyncapi).toEqual([
      expect.objectContaining({
        code: 'ASYNCAPI_GRAPH_INPUT',
        message: 'Missing AsyncAPI document "events/missing.yaml".',
      }),
      expect.objectContaining({
        code: 'ASYNCAPI_GRAPH_INPUT',
        message: 'Missing AsyncAPI document "' + peerOutput + '".',
      }),
      expect.objectContaining({
        code: 'ASYNCAPI_GRAPH_MANIFEST',
        message: expect.stringContaining(
          'target "lint" already has a different executor',
        ),
      }),
    ]);
    expect(md.peer?.metadata.contractDiagnostics.asyncapi).toEqual([
      expect.objectContaining({
        code: 'ASYNCAPI_GRAPH_DEPENDENCY',
        message: expect.stringContaining('overlaps "' + peerOutput + '"'),
      }),
    ]);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it.each([
  ['check-generated', 'must keep the AsyncAPI drift executor'],
  ['codegen', 'has a conflicting target'],
])(
  'keeps template and model dependencies when an authored %s target conflicts',
  async (conflictingTarget, message) => {
    const workspaceRoot = mkdtempSync(
      join(tmpdir(), 'asyncapi-report-generated-'),
    );
    try {
      const files = {
        events: ['project.json', 'api.yaml'],
        models: ['project.json', 'asyncapi.codegen.json'],
        ports: ['project.json', 'asyncapi.codegen.json'],
        templates: ['project.json', 'template.cjs', 'parameters.schema.json'],
      };
      for (const root of Object.keys(files))
        mkdirSync(join(workspaceRoot, root));
      const write = (file: string, data: object | string) =>
        writeFileSync(
          join(workspaceRoot, file),
          typeof data === 'string' ? data : JSON.stringify(data),
        );
      write('events/project.json', {
        name: 'events',
        metadata: { asyncapi: { entry: 'api.yaml' } },
      });
      write('events/api.yaml', 'asyncapi: 3.0.0');
      write('models/project.json', { name: 'models' });
      write('models/asyncapi.codegen.json', {
        contract: 'events',
        mode: 'models',
        language: 'go',
        package: 'models',
      });
      write('ports/project.json', {
        name: 'ports',
        targets: { [conflictingTarget]: { command: 'echo authored' } },
      });
      write('ports/asyncapi.codegen.json', {
        contract: 'events',
        mode: 'template',
        template: 'templates',
        modelProject: 'models',
        generatedMode: 'committed',
        outputDirectory: 'generated',
      });
      write('templates/project.json', { name: 'templates' });
      write('templates/template.cjs', 'module.exports = () => ({})');
      write('templates/parameters.schema.json', {
        type: 'object',
        properties: {},
        additionalProperties: false,
      });
      const options = { onGraphError: 'report' };
      const context = { workspaceRoot, nxJsonConfiguration: {} };
      const paths = Object.entries(files).flatMap(([root, names]) =>
        names.map((name) => root + '/' + name),
      );
      const nodes = Object.assign(
        {},
        ...(
          await createNodesV2[1](
            paths.filter(
              (path) =>
                path.endsWith('.json') && !path.endsWith('.schema.json'),
            ),
            options,
            context,
          )
        ).map(([, result]) => result.projects),
      );
      const fileMap = {
        projectFileMap: Object.fromEntries(
          Object.entries(files).map(([root, names]) => [
            root,
            names.map((name) => ({ file: root + '/' + name, hash: 'file' })),
          ]),
        ),
        nonProjectFiles: [],
      };
      const edges = await createDependencies(options, {
        ...context,
        projects: {
          events: { ...nodes.events, root: 'events' },
          models: { ...nodes.models, root: 'models' },
          ports: {
            ...nodes.ports,
            root: 'ports',
            targets: {
              ...nodes.ports.targets,
              [conflictingTarget]: { executor: 'nx:run-commands' },
            },
          },
          templates: { root: 'templates' },
        },
        fileMap,
        filesToProcess: fileMap,
        externalNodes: {},
      });
      const metadata = createMetadata(
        { nodes: {}, dependencies: {} },
        options,
        context,
      );
      const diagnostics = [
        ...(nodes.ports.metadata?.contractDiagnostics?.asyncapi ?? []),
        ...(metadata.ports?.metadata.contractDiagnostics.asyncapi ?? []),
      ];
      expect(diagnostics).toContainEqual(
        expect.objectContaining({ message: expect.stringContaining(message) }),
      );
      expect(edges.filter(({ source }) => source === 'ports')).toEqual(
        ['events', 'templates', 'models'].map((target) => ({
          source: 'ports',
          target,
          type: 'implicit',
        })),
      );
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  },
);

it.each([undefined, { onGraphError: 'throw' }])(
  'keeps a strict registration scoped while protecting report-mode writers (%j)',
  async (strictOptions) => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'asyncapi-scoped-'));
    try {
      const reportOptions = {
        onGraphError: 'report',
        bundleTargetName: 'archive',
        bundleDirectory: 'dist/event-bundles',
      };
      const output = 'dist/event-bundles/peer/asyncapi.yaml';
      const files: Record<string, string> = {
        'peer/api.yaml': 'asyncapi: 3.0.0',
        [output]: 'asyncapi: 3.0.0',
        'shared/payload.yaml': 'type: string',
        'events/api.yaml': [
          'asyncapi: 3.0.0',
          'components:',
          '  peer: { $ref: ../' + output + ' }',
          '  shared: { $ref: ../shared/payload.yaml }',
        ].join('\n'),
      };
      for (const name of ['events', 'peer']) {
        files[name + '/project.json'] = JSON.stringify({
          name,
          metadata: { asyncapi: { entry: 'api.yaml' } },
        });
      }
      for (const [path, value] of Object.entries(files)) {
        mkdirSync(join(workspaceRoot, path, '..'), { recursive: true });
        writeFileSync(join(workspaceRoot, path), value);
      }
      const plugin = '@hao-nx-toolkit/asyncapi';
      const context = {
        workspaceRoot,
        nxJsonConfiguration: {
          plugins: [
            { plugin, include: ['events/**'], options: strictOptions },
            { plugin, include: ['peer/**'], options: reportOptions },
          ],
        },
      };
      const infer = async (root: string, options: unknown) => {
        const [[, { projects }]] = await createNodesV2[1](
          [root + '/project.json'],
          options,
          context,
        );
        return { ...projects?.[root], root };
      };
      const projects = {
        events: await infer('events', strictOptions),
        peer: await infer('peer', reportOptions),
        shared: { root: 'shared' },
      };
      const fileMap = {
        projectFileMap: {
          shared: [{ file: 'shared/payload.yaml', hash: 'shared' }],
        },
        nonProjectFiles: [],
      };
      const dependenciesContext = {
        ...context,
        projects,
        fileMap,
        filesToProcess: fileMap,
        externalNodes: {},
      };
      expect(
        await createDependencies(strictOptions, dependenciesContext),
      ).toEqual([{ source: 'events', target: 'shared', type: 'implicit' }]);
      expect(
        await createDependencies(reportOptions, dependenciesContext),
      ).toEqual([]);
      const metadata = createMetadata(
        { nodes: {}, dependencies: {} },
        reportOptions,
        context,
      );
      expect(metadata).toEqual({
        peer: {
          metadata: {
            contractDiagnostics: {
              asyncapi: [
                expect.objectContaining({
                  project: 'peer',
                  file: 'peer/api.yaml',
                  code: 'ASYNCAPI_GRAPH_DEPENDENCY',
                  message: expect.stringContaining(
                    'peer:archive bundle output "' + output + '" overlaps',
                  ),
                }),
              ],
            },
          },
        },
      });
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  },
);

it('checks caching on an authored AsyncAPI deletions target', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'asyncapi-governance-'));
  try {
    const file = 'project.json';
    const project = {
      name: 'governance',
      root: '.',
      targets: {
        'check-deletions': {
          executor: '@hao-nx-toolkit/asyncapi:check-deletions',
          cache: true,
        },
      },
    };
    writeFileSync(join(workspaceRoot, file), JSON.stringify(project));
    const options = { onGraphError: 'report' };
    const context = {
      workspaceRoot,
      nxJsonConfiguration: {
        plugins: [{ plugin: '@hao-nx-toolkit/asyncapi', options }],
      },
    };
    await createNodesV2[1]([file], options, context);
    const fileMap = { projectFileMap: {}, nonProjectFiles: [] };
    await createDependencies(options, {
      ...context,
      projects: { governance: project },
      fileMap,
      filesToProcess: fileMap,
      externalNodes: {},
    });
    const metadata = createMetadata(
      { nodes: {}, dependencies: {} },
      options,
      context,
    );
    expect(metadata.governance?.metadata.contractDiagnostics.asyncapi).toEqual([
      expect.objectContaining({
        code: 'ASYNCAPI_GRAPH_DEPENDENCY',
        file,
        message:
          'governance:check-deletions governance must remain uncached and run to completion.',
      }),
    ]);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
