import { execa } from 'execa';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const scope = '@hao-nx-toolkit/';
const toolkitVersion = '0.6.0';
const protobufBufVersion = '1.76.0';
const repository = join(import.meta.dirname, '../../..');
const workspaceRequire = createRequire(import.meta.url);

async function fixture(plugins: string[], isolate: boolean) {
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'contract-diagnostics-')),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('NX_') && key !== 'NODE_PATH',
    ),
  );
  const nx = (args: string[]) =>
    execa(
      process.execPath,
      [workspaceRequire.resolve('nx/bin/nx.js'), ...args],
      {
        cwd: workspace,
        env: {
          ...env,
          FORCE_COLOR: '0',
          NX_DAEMON: 'false',
          NX_ISOLATE_PLUGINS: String(isolate),
          NX_NO_CLOUD: 'true',
        },
        extendEnv: false,
        timeout: 30_000,
      },
    );
  const put = async (path: string, value: object | string) =>
    writeFile(
      join(workspace, path),
      typeof value === 'string' ? value : JSON.stringify(value),
    );
  await mkdir(join(workspace, 'node_modules', scope), { recursive: true });
  await symlink(
    join(repository, 'node_modules/nx'),
    join(workspace, 'node_modules/nx'),
    'junction',
  );
  for (const plugin of plugins) {
    await symlink(
      join(repository, 'packages', plugin),
      join(workspace, 'node_modules', scope, plugin),
      'junction',
    );
  }
  await put('package.json', {
    name: 'graph-diagnostics-fixture',
    private: true,
  });
  return { workspace, nx, put, env };
}

function removeWorkspace(workspace: string) {
  // Windows can briefly hold the workspace open after an Nx subprocess exits.
  return rm(workspace, {
    recursive: true,
    force: true,
    maxRetries: 8,
    retryDelay: 200,
  });
}

async function declareProtobufDependencies(
  put: Awaited<ReturnType<typeof fixture>>['put'],
) {
  const dependencies = {
    [scope + 'protobuf']: toolkitVersion,
    '@bufbuild/buf': protobufBufVersion,
  };
  const manifest = {
    name: 'graph-diagnostics-fixture',
    private: true,
    dependencies,
  };
  await put('package.json', manifest);
  await put('package-lock.json', {
    name: manifest.name,
    lockfileVersion: 3,
    packages: {
      '': manifest,
      ...Object.fromEntries(
        Object.entries(dependencies).map(([name, version]) => [
          'node_modules/' + name,
          { version },
        ]),
      ),
    },
  });
}

it('checks unaffected contract errors across the workspace and passes after repair', async () => {
  const { workspace, nx, put } = await fixture(['openapi'], false);
  try {
    for (const project of ['catalog', 'shared', 'healthy', 'contracts'])
      await mkdir(join(workspace, project));
    await put('catalog/project.json', {
      name: 'catalog',
      metadata: { openapi: { entry: 'openapi.yaml' } },
    });
    await put('catalog/redocly.yaml', 'extends: [recommended]');
    await put('catalog/openapi.yaml', '$ref: ./missing.yaml');
    await put('shared/project.json', { name: 'shared' });
    await put('shared/file.txt', 'shared input');
    await put('healthy/project.json', {
      name: 'healthy',
      implicitDependencies: ['shared'],
      targets: { build: { command: 'node --version' } },
    });
    await put('contracts/project.json', {
      name: 'contracts',
      targets: {
        check: { executor: scope + 'openapi:check-graph', cache: false },
      },
    });
    const configure = (policy?: 'throw' | 'report', exclude?: string[]) =>
      put('nx.json', {
        neverConnectToCloud: true,
        plugins: [
          policy
            ? {
                plugin: scope + 'openapi',
                options: { onGraphError: policy },
                exclude,
              }
            : scope + 'openapi',
        ],
      });

    for (const policy of [undefined, 'throw'] as const) {
      await configure(policy);
      await expect(nx(['show', 'projects'])).rejects.toThrow(
        /catalog\/openapi.yaml.*catalog\/missing.yaml/,
      );
    }
    await configure('report');
    expect(
      JSON.parse((await nx(['show', 'projects', '--json'])).stdout),
    ).toContain('catalog');
    const affected = JSON.parse(
      (
        await nx([
          'show',
          'projects',
          '--affected',
          '--files=shared/file.txt',
          '--json',
        ])
      ).stdout,
    );
    expect(affected.sort()).toEqual(['healthy', 'shared']);
    await nx(['run', 'healthy:build']);
    const graph = async () =>
      JSON.parse((await nx(['graph', '--print'])).stdout).graph;
    const initial = await graph();
    expect(initial.dependencies.healthy).toContainEqual(
      expect.objectContaining({ source: 'healthy', target: 'shared' }),
    );
    const [error] =
      initial.nodes.catalog.data.metadata.contractDiagnostics.openapi;
    expect(error).toMatchObject({
      plugin: scope + 'openapi',
      file: 'catalog/openapi.yaml',
      project: 'catalog',
      code: 'OPENAPI_GRAPH_INPUT',
    });
    const check = () => nx(['run', 'contracts:check', '--output-style=static']);
    await expect(check()).rejects.toThrow(error.message);
    await put('catalog/preset.yaml', 'extra: { $ref: null }');
    await put('catalog/service.yaml', 'schema: { $ref: null }');
    await put('catalog/plugin.cjs', 'module.exports = {};');
    const redoclyConfig = {
      extra: [{ $ref: './absent-config.yaml' }, { $ref: null }],
      plugins: ['./absent-plugin.cjs', './plugin.cjs'],
      extends: ['./absent-preset.yaml', './preset.yaml'],
      apis: {
        missing: { root: './absent-service.yaml' },
        existing: { root: './service.yaml' },
      },
    };
    await put('catalog/redocly.yaml', redoclyConfig);
    const combined = (await graph()).nodes.catalog.data.metadata
      .contractDiagnostics.openapi;
    const malformed = ['redocly.yaml', 'preset.yaml', 'service.yaml'].map(
      (file) => ({
        plugin: scope + 'openapi',
        file: 'catalog/' + file,
        project: 'catalog',
        code: 'OPENAPI_GRAPH_INPUT',
        message: 'Invalid $ref. Use a local file or JSON pointer reference.',
      }),
    );
    const missing = [
      'absent-config.yaml',
      'absent-plugin.cjs',
      'absent-preset.yaml',
      'absent-service.yaml',
    ];
    expect(combined).toEqual(
      expect.arrayContaining([
        error,
        ...malformed,
        ...missing.map((file) =>
          expect.objectContaining({
            plugin: scope + 'openapi',
            file: 'catalog/redocly.yaml',
            project: 'catalog',
            code: 'OPENAPI_GRAPH_INPUT',
            message: expect.stringContaining(
              `"catalog/${file}" cannot be tracked`,
            ),
          }),
        ),
      ]),
    );
    expect(combined).toHaveLength(8);
    const failedCheck = check();
    await expect(failedCheck).rejects.toMatchObject({ exitCode: 1 });
    for (const { plugin, code, file, project, message } of combined) {
      await expect(failedCheck).rejects.toThrow(
        `[${plugin} ${code}] ${file} (${project}): ${message}`,
      );
    }
    await put('catalog/redocly.yaml', {
      ...redoclyConfig,
      extra: [...redoclyConfig.extra].reverse(),
    });
    expect(
      (await graph()).nodes.catalog.data.metadata.contractDiagnostics.openapi,
    ).toEqual(expect.arrayContaining(combined));
    await put('catalog/redocly.yaml', 'extends: [recommended]');
    await put('catalog/missing.yaml', 'openapi: 3.0.3');
    await check();
    expect(
      (await graph()).nodes.catalog.data.metadata.contractDiagnostics?.openapi,
    ).toBeUndefined();
    await put('nx.json', {
      neverConnectToCloud: true,
      plugins: [
        { plugin: scope + 'openapi', options: { onGraphError: 'report' } },
      ],
      targetDefaults: { check: { cache: true } },
    });
    await put('contracts/project.json', {
      name: 'contracts',
      targets: { check: { executor: scope + 'openapi:check-graph' } },
    });
    await expect(check()).rejects.toThrow(/check-graph.*must remain uncached/);
    await configure('report');
    // A deterministic CLI substitute exercises actual Nx inference, hashing,
    // cache and executor output publication without installing Redocly.
    await mkdir(join(workspace, 'node_modules/@redocly/cli'), {
      recursive: true,
    });
    await put('node_modules/@redocly/cli/package.json', {
      name: '@redocly/cli',
      version: '2.0.0',
      bin: { redocly: 'cli.cjs' },
    });
    await put(
      'node_modules/@redocly/cli/cli.cjs',
      `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      if (args[0] === 'bundle') fs.copyFileSync(args[1], args[args.indexOf('--output') + 1]);
      else if (args[0] !== 'lint') process.exitCode = 1;
    `,
    );
    const dependencies = {
      '@redocly/cli': '2.0.0',
      [scope + 'openapi']: toolkitVersion,
    };
    await put('package.json', {
      name: 'graph-diagnostics-fixture',
      private: true,
      dependencies,
    });
    await put('package-lock.json', {
      name: 'graph-diagnostics-fixture',
      lockfileVersion: 3,
      packages: {
        '': { name: 'graph-diagnostics-fixture', dependencies },
        'node_modules/@redocly/cli': { version: '2.0.0' },
        ['node_modules/' + scope + 'openapi']: { version: toolkitVersion },
      },
    });
    const api =
      'openapi: 3.0.3\ninfo: {title: Catalog, version: 1.0.0}\npaths: {}\n';
    await put('catalog/openapi.yaml', api);
    await mkdir(join(workspace, 'sibling'));
    await put('sibling/project.json', {
      name: 'sibling',
      metadata: { openapi: { entry: 'openapi.yaml' } },
    });
    await put('sibling/openapi.yaml', '$ref: ./absent.yaml');
    await put('sibling/redocly.yaml', 'extends: [recommended]');
    await nx(['run', 'catalog:lint']);
    await rm(join(workspace, 'sibling'), { recursive: true, force: true });
    const bundle = () => nx(['run', 'catalog:bundle', '--output-style=static']);
    await bundle();
    expect((await bundle()).stdout).toMatch(/catalog:bundle +\[local cache\]/);
    const artifact = 'dist/contracts/catalog/openapi.yaml';
    expect(await readFile(join(workspace, artifact), 'utf8')).toBe(api);

    await mkdir(join(workspace, 'conflict'));
    await put('conflict/project.json', {
      name: 'conflict',
      metadata: { openapi: { entry: 'openapi.yaml' } },
      targets: { bundle: { outputs: ['{workspaceRoot}/' + artifact] } },
    });
    await put('conflict/openapi.yaml', api);
    await put('conflict/redocly.yaml', 'extends: [recommended]');
    const bytes = 'Bytes on disk must survive a rejected cache restoration.';
    await put(artifact, bytes);
    const collisionGraph = await graph();
    const collisionCheck = check();
    await expect(collisionCheck).rejects.toMatchObject({ exitCode: 1 });
    for (const [owner, peer] of [
      ['catalog', 'conflict'],
      ['conflict', 'catalog'],
    ]) {
      const file = owner + '/project.json';
      const code = 'OPENAPI_GRAPH_BUNDLE_OUTPUT';
      const problem = `${owner}:bundle bundle output "${artifact}" overlaps the bundle output for "${peer}:bundle"`;
      expect(
        collisionGraph.nodes[owner].data.metadata.contractDiagnostics.openapi,
      ).toEqual([
        {
          plugin: scope + 'openapi',
          project: owner,
          file,
          code,
          message: expect.stringContaining(problem),
        },
      ]);
      const diagnostic = `[${scope}openapi ${code}] ${file} (${owner}): ${problem}`;
      await expect(collisionCheck).rejects.toThrow(diagnostic);
      await nx(['run', `${owner}:lint`, '--skip-nx-cache']);
      for (const cacheOptions of [[], ['--skip-nx-cache']]) {
        const blockedBundle = nx([
          'run',
          `${owner}:bundle`,
          '--output-style=static',
          ...cacheOptions,
        ]);
        await expect(blockedBundle).rejects.toMatchObject({ exitCode: 1 });
        await expect(blockedBundle).rejects.toThrow(diagnostic);
        expect(await readFile(join(workspace, artifact), 'utf8')).toBe(bytes);
      }
    }

    await put('conflict/project.json', {
      name: 'conflict',
      metadata: {
        openapi: {
          entry: 'openapi.yaml',
          additionalInputs: ['{workspaceRoot}/' + artifact],
        },
      },
      targets: { lint: { command: 'node --version' } },
    });
    await put('conflict/openapi.yaml', '$ref: ./conflict-missing.yaml');
    const blockedCheck = check();
    await expect(blockedCheck).rejects.toThrow(/overlaps.*additionalInputs/);
    await expect(blockedCheck).rejects.toThrow(/conflict-missing\.yaml/);
    await expect(blockedCheck).rejects.toThrow(/lintTargetName/);
    await nx(['run', 'healthy:build']);
    for (const cacheOptions of [[], ['--skip-nx-cache']]) {
      await expect(
        nx(['run', 'catalog:bundle', '--output-style=static', ...cacheOptions]),
      ).rejects.toThrow(/OPENAPI_GRAPH_INPUT.*overlaps.*additionalInputs/);
      expect(await readFile(join(workspace, artifact), 'utf8')).toBe(bytes);
    }

    await configure('report', ['conflict/**']);
    await check();
    expect(
      (await graph()).nodes.conflict.data.metadata.openapiContractSource,
    ).toBeUndefined();
    await bundle();
    expect(await readFile(join(workspace, artifact), 'utf8')).toBe(api);
    await configure('report');

    const peer = {
      name: 'conflict',
      metadata: { openapi: { entry: 'openapi.yaml' } },
    };
    await put('conflict/project.json', {
      ...peer,
      targets: { lint: { command: 'node --version' } },
    });
    await put('conflict/openapi.yaml', api);
    await expect(check()).rejects.toThrow(
      /OPENAPI_GRAPH_TARGET.*lintTargetName/,
    );
    await put(artifact, bytes);
    await bundle();
    expect(await readFile(join(workspace, artifact), 'utf8')).toBe(api);

    await put('conflict/project.json', peer);
    await check();
    expect(
      (await graph()).nodes.conflict.data.metadata.contractDiagnostics?.openapi,
    ).toBeUndefined();
  } finally {
    await removeWorkspace(workspace);
  }
}, 120_000);

it('checks discovery errors from every registered protocol with one executor', async () => {
  const plugins = ['openapi', 'asyncapi', 'protobuf'];
  const { workspace, nx, put } = await fixture(plugins, true);
  try {
    await put('nx.json', {
      neverConnectToCloud: true,
      plugins: plugins.map((name) => ({
        plugin: scope + name,
        options: { onGraphError: 'report' },
      })),
    });
    for (const name of [
      'contracts',
      'http',
      'events',
      'stubs',
      'syntax',
      'invalid-events',
    ])
      await mkdir(join(workspace, name));
    await put('contracts/project.json', {
      name: 'contracts',
      targets: {
        check: { executor: scope + 'protobuf:check-graph', cache: false },
      },
    });
    await put('http/project.json', {
      name: 'http',
      metadata: { openapi: { entry: 'api.txt' } },
    });
    await put('events/project.json', {
      name: 'events',
      metadata: { asyncapi: { entry: 'api.yaml' } },
    });
    await put('events/api.yaml', 'asyncapi: 2.6.0');
    await put('stubs/project.json', { name: 'stubs' });
    await put(
      'stubs/protobuf.codegen.json',
      JSON.stringify({
        contract: 'inventory',
        config: 'buf.gen.yaml',
        outputDirectory: 'generated',
        generatedMode: 'ephemeral',
      }),
    );
    await put('stubs/buf.gen.yaml', 'version: v1');
    await put('syntax/project.json', { name: 'syntax' });
    await put('syntax/protobuf.codegen.json', '{');
    await put('invalid-events/project.json', { name: 'invalid-events' });
    await put('invalid-events/asyncapi.codegen.json', '{');
    await mkdir(join(workspace, 'orphan'));
    await put('orphan/asyncapi.codegen.json', '{');
    const check = nx(['run', 'contracts:check', '--output-style=static']);
    await expect(check).rejects.toThrow(
      /openapi OPENAPI_GRAPH_MANIFEST\] http\/project.json/,
    );
    await expect(check).rejects.toThrow(
      /asyncapi ASYNCAPI_GRAPH_INPUT\] events\/api.yaml/,
    );
    await expect(check).rejects.toThrow(
      /asyncapi ASYNCAPI_GRAPH_MANIFEST\] orphan\/asyncapi.codegen.json/,
    );
    await expect(check).rejects.toThrow(
      /protobuf PROTOBUF_GRAPH_MANIFEST\] stubs\/protobuf.codegen.json/,
    );
    await expect(check).rejects.toThrow(
      /protobuf PROTOBUF_GRAPH_MANIFEST\] syntax\/protobuf.codegen.json/,
    );
    await expect(check).rejects.toThrow(
      /asyncapi ASYNCAPI_GRAPH_MANIFEST\] invalid-events\/asyncapi.codegen.json/,
    );
  } finally {
    await removeWorkspace(workspace);
  }
}, 120_000);

it('protects a missing AsyncAPI document from an overlapping peer bundle output', async () => {
  const { workspace, nx, put } = await fixture(['asyncapi'], true);
  try {
    await put('nx.json', {
      neverConnectToCloud: true,
      plugins: [
        { plugin: scope + 'asyncapi', options: { onGraphError: 'report' } },
      ],
    });
    for (const name of ['events', 'peer']) {
      await mkdir(join(workspace, name));
      await put(name + '/project.json', {
        name,
        metadata: { asyncapi: { entry: 'api.yaml' } },
      });
    }
    const protectedPath = 'dist/contracts/asyncapi/peer/asyncapi.yaml';
    await put(
      'events/api.yaml',
      'asyncapi: 3.0.0\ncomponents:\n  first: { $ref: ./absent.yaml }\n' +
        '  second: { $ref: ../' +
        protectedPath +
        ' }',
    );
    await put('peer/api.yaml', 'asyncapi: 3.0.0');
    const graph = JSON.parse((await nx(['graph', '--print'])).stdout).graph;
    expect(
      graph.nodes.peer.data.metadata.contractDiagnostics?.asyncapi,
    ).toEqual([
      expect.objectContaining({
        project: 'peer',
        code: 'ASYNCAPI_GRAPH_DEPENDENCY',
        message: expect.stringContaining('overlaps "' + protectedPath + '"'),
      }),
    ]);
    await expect(nx(['run', 'peer:bundle'])).rejects.toThrow(
      /ASYNCAPI_GRAPH_DEPENDENCY.*overlaps/,
    );
    await expect(
      readFile(join(workspace, protectedPath)),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    });
  } finally {
    await removeWorkspace(workspace);
  }
}, 120_000);

it('restores AsyncAPI graph and affected selection after only a template repair', async () => {
  const { workspace, nx, put } = await fixture(['asyncapi'], true);
  try {
    await put('nx.json', {
      neverConnectToCloud: true,
      plugins: [
        { plugin: scope + 'asyncapi', options: { onGraphError: 'report' } },
      ],
    });
    for (const name of [
      'events',
      'ports',
      'models',
      'templates',
      'contracts',
    ]) {
      await mkdir(join(workspace, name));
      await put(name + '/project.json', { name });
    }
    await put('events/project.json', {
      name: 'events',
      metadata: { asyncapi: { entry: 'api.yaml' } },
    });
    await put('events/api.yaml', 'asyncapi: 3.0.0');
    await put('ports/asyncapi.codegen.json', {
      contract: 'events',
      mode: 'template',
      template: 'templates',
      generatedMode: 'ephemeral',
    });
    await put('models/asyncapi.codegen.json', {
      contract: 'events',
      mode: 'models',
      language: 'go',
      package: 'models',
      generatedMode: 'committed',
    });
    await put('templates/parameters.schema.json', {
      type: 'object',
      additionalProperties: false,
      properties: {},
    });
    await put('contracts/project.json', {
      name: 'contracts',
      targets: {
        check: { executor: scope + 'asyncapi:check-graph', cache: false },
      },
    });

    const graph = async () =>
      JSON.parse((await nx(['graph', '--print'])).stdout).graph;
    const check = () => nx(['run', 'contracts:check', '--output-style=static']);
    const affected = async (path: string) =>
      JSON.parse(
        (
          await nx([
            'show',
            'projects',
            '--affected',
            '--files=' + path,
            '--json',
          ])
        ).stdout,
      ).sort();
    const initial = await graph();
    expect(initial.dependencies.ports).toEqual([]);
    expect(initial.nodes.models.data.targets['check-generated']).toMatchObject({
      executor: scope + 'asyncapi:check-generated',
      cache: false,
      outputs: [],
    });
    await expect(check()).rejects.toThrow(
      /ASYNCAPI_GRAPH_MANIFEST.*ports\/asyncapi.codegen.json.*Missing AsyncAPI template file template.cjs/,
    );
    expect(await affected('events/api.yaml')).toEqual(['events', 'models']);

    await put('templates/template.cjs', 'module.exports = () => ({});');
    const repaired = await graph();
    expect(repaired.dependencies.ports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'ports', target: 'events' }),
        expect.objectContaining({ source: 'ports', target: 'templates' }),
      ]),
    );
    expect(
      repaired.nodes.ports.data.metadata?.contractDiagnostics?.asyncapi,
    ).toBeUndefined();
    expect(repaired.nodes.models.data.targets).toEqual(
      initial.nodes.models.data.targets,
    );
    expect(await affected('events/api.yaml')).toEqual([
      'events',
      'models',
      'ports',
    ]);
    await check();
  } finally {
    await removeWorkspace(workspace);
  }
}, 120_000);

it('protects prior output when an AsyncAPI manifest explicitly declares null', async () => {
  const { workspace, nx, put } = await fixture(['openapi', 'asyncapi'], false);
  const artifact = 'models/previous-output/catalog/openapi.yaml';
  const api =
    'openapi: 3.0.3\ninfo: {title: Catalog, version: 1.0.0}\npaths: {}\n';
  try {
    for (const name of ['catalog', 'events', 'models'])
      await mkdir(join(workspace, name));
    await put('nx.json', {
      neverConnectToCloud: true,
      plugins: [
        {
          plugin: scope + 'openapi',
          options: {
            onGraphError: 'report',
            bundleDirectory: 'models/previous-output',
          },
        },
        { plugin: scope + 'asyncapi', options: { onGraphError: 'report' } },
      ],
    });
    await put('catalog/project.json', {
      name: 'catalog',
      metadata: { openapi: { entry: 'api.yaml' } },
    });
    await put('catalog/api.yaml', api);
    await put('catalog/redocly.yaml', 'extends: [recommended]');
    await put('events/project.json', {
      name: 'events',
      metadata: { asyncapi: { entry: 'api.yaml' } },
    });
    await put('events/api.yaml', 'asyncapi: 3.0.0');
    await put('models/project.json', { name: 'models' });
    await put('.nxignore', artifact + '\n');
    await mkdir(join(workspace, 'node_modules/@redocly/cli'), {
      recursive: true,
    });
    await put('node_modules/@redocly/cli/package.json', {
      name: '@redocly/cli',
      version: '2.0.0',
      bin: { redocly: 'cli.cjs' },
    });
    await put(
      'node_modules/@redocly/cli/cli.cjs',
      `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      if (args[0] === 'bundle') fs.copyFileSync(args[1], args[args.indexOf('--output') + 1]);
      else if (args[0] !== 'lint') process.exitCode = 1;
      `,
    );
    const dependencies = {
      '@redocly/cli': '2.0.0',
      [scope + 'openapi']: toolkitVersion,
    };
    await put('package.json', {
      name: 'graph-diagnostics-fixture',
      private: true,
      dependencies,
    });
    await put('package-lock.json', {
      name: 'graph-diagnostics-fixture',
      lockfileVersion: 3,
      packages: {
        '': { name: 'graph-diagnostics-fixture', dependencies },
        'node_modules/@redocly/cli': { version: '2.0.0' },
        ['node_modules/' + scope + 'openapi']: { version: toolkitVersion },
      },
    });

    const bundle = (...options: string[]) =>
      nx(['run', 'catalog:bundle', '--output-style=static', ...options]);
    await bundle();
    expect((await bundle()).stdout).toMatch(/catalog:bundle +\[local cache\]/);
    const sentinel = 'Previous AsyncAPI output.\n';
    await put(artifact, sentinel);
    const manifest = {
      contract: 'events',
      mode: 'models',
      language: 'go',
      package: 'events',
    };
    await put('models/asyncapi.codegen.json', {
      ...manifest,
      outputDirectory: null,
    });
    const project = async (name: string) =>
      JSON.parse((await nx(['show', 'project', name, '--json'])).stdout);
    expect(
      (await project('models')).metadata.contractDiagnostics.asyncapi,
    ).toEqual([
      expect.objectContaining({
        code: 'ASYNCAPI_GRAPH_MANIFEST',
        file: 'models/asyncapi.codegen.json',
      }),
    ]);
    for (const options of [[], ['--skip-nx-cache']]) {
      await expect(bundle(...options)).rejects.toThrow(
        /OPENAPI_GRAPH_BUNDLE_OUTPUT.*overlaps reserved output "models".*"models\/asyncapi.codegen.json"/,
      );
      expect(await readFile(join(workspace, artifact), 'utf8')).toBe(sentinel);
    }
    await nx(['run', 'catalog:lint']);

    await put('models/asyncapi.codegen.json', manifest);
    expect((await project('models')).targets.codegen.outputs).toEqual([
      '{workspaceRoot}/models/generated',
    ]);
    expect(
      (await project('catalog')).metadata.contractDiagnostics?.openapi,
    ).toBeUndefined();
    await bundle('--skip-nx-cache');
    expect(await readFile(join(workspace, artifact), 'utf8')).toBe(api);
  } finally {
    await removeWorkspace(workspace);
  }
}, 120_000);

it.each([
  { reverse: false, isolate: false, secondOptions: undefined },
  { reverse: true, isolate: true, secondOptions: { onGraphError: 'throw' } },
  { reverse: false, isolate: true, secondOptions: { onGraphError: 'report' } },
])(
  'handles scoped Protobuf dependencies (reverse=$reverse, isolate=$isolate, second=$secondOptions)',
  async ({ reverse, isolate, secondOptions }) => {
    const { workspace, nx, put } = await fixture(['protobuf'], isolate);
    try {
      const registrations = [
        {
          plugin: scope + 'protobuf',
          include: ['inventory-sdk/**'],
          options: { onGraphError: 'report' },
        },
        {
          plugin: scope + 'protobuf',
          exclude: ['inventory-sdk/**'],
          options: secondOptions,
        },
      ];
      await put('nx.json', {
        neverConnectToCloud: true,
        plugins: reverse ? registrations.reverse() : registrations,
      });
      for (const name of [
        'inventory',
        'inventory-sdk',
        'peer-sdk',
        'contracts',
      ])
        await mkdir(join(workspace, name));
      await put('inventory/project.json', {
        name: 'inventory',
        metadata: { protobuf: { config: 'buf.yaml' } },
        targets: { status: { command: 'node --version' } },
      });
      await put('inventory/buf.yaml', 'version: v2');
      await put('contracts/project.json', {
        name: 'contracts',
        targets: {
          check: { executor: scope + 'protobuf:check-graph', cache: false },
        },
      });
      for (const name of ['inventory-sdk', 'peer-sdk']) {
        await put(name + '/project.json', { name });
        await put(
          name + '/buf.gen.yaml',
          'version: v2\nplugins: [{local: protoc-gen-go, out: generated}]',
        );
      }
      const setContract = (
        project: string,
        contract: string,
        workingDirectory?: string,
      ) =>
        put(project + '/protobuf.codegen.json', {
          contract,
          config: 'buf.gen.yaml',
          generatedMode: 'ephemeral',
          outputDirectory: 'generated',
          workingDirectory,
        });
      const graph = async () =>
        JSON.parse((await nx(['graph', '--print'])).stdout).graph;
      const projects = async () =>
        JSON.parse((await nx(['show', 'projects', '--json'])).stdout);
      const check = () =>
        nx(['run', 'contracts:check', '--output-style=static']);
      const diagnostic = (project: string) =>
        expect.objectContaining({
          plugin: '@hao-nx-toolkit/protobuf',
          project,
          file: project + '/protobuf.codegen.json',
          code: 'PROTOBUF_GRAPH_DEPENDENCY',
          message: expect.stringContaining(
            'Check target overrides and plugin registration.',
          ),
        });

      await setContract('inventory-sdk', 'absent');
      await setContract('peer-sdk', 'inventory');
      expect(await projects()).toEqual(
        expect.arrayContaining(['inventory', 'inventory-sdk', 'peer-sdk']),
      );
      const broken = await graph();
      expect(
        broken.nodes['inventory-sdk'].data.metadata.contractDiagnostics
          .protobuf,
      ).toEqual([diagnostic('inventory-sdk')]);
      expect(broken.dependencies['peer-sdk']).toEqual([
        {
          source: 'peer-sdk',
          target: 'inventory',
          type:
            secondOptions?.onGraphError === 'report' ? 'implicit' : 'static',
        },
      ]);
      await expect(check()).rejects.toThrow(
        /protobuf PROTOBUF_GRAPH_DEPENDENCY\] inventory-sdk\/protobuf.codegen.json/,
      );
      const affected = await nx([
        'show',
        'projects',
        '--affected',
        '--files',
        'inventory/buf.yaml',
        '--json',
      ]);
      expect(JSON.parse(affected.stdout).sort()).toEqual([
        'inventory',
        'peer-sdk',
      ]);
      await nx(['run', 'inventory:status', '--output-style=static']);

      await setContract('peer-sdk', 'absent');
      if (secondOptions?.onGraphError === 'report') {
        const bothBroken = await graph();
        expect(
          bothBroken.nodes['peer-sdk'].data.metadata.contractDiagnostics
            .protobuf,
        ).toEqual([diagnostic('peer-sdk')]);
        expect(
          bothBroken.nodes['inventory-sdk'].data.metadata.contractDiagnostics
            .protobuf,
        ).toEqual([diagnostic('inventory-sdk')]);
        await expect(check()).rejects.toThrow(
          /inventory-sdk\/protobuf.codegen.json.*\n.*peer-sdk\/protobuf.codegen.json/s,
        );

        await declareProtobufDependencies(put);
        await mkdir(join(workspace, 'peer-sdk/generated.protobuf-staging'));
        await setContract(
          'inventory-sdk',
          'inventory',
          'peer-sdk/generated.protobuf-staging',
        );
        const collision = await graph();
        expect(
          collision.nodes['inventory-sdk'].data.metadata.contractDiagnostics
            ?.protobuf,
        ).toEqual([
          expect.objectContaining({
            file: 'inventory-sdk/protobuf.codegen.json',
            code: 'PROTOBUF_GRAPH_DEPENDENCY',
            message: expect.stringContaining(
              'overlaps generated output or staging for "peer-sdk/generated"',
            ),
          }),
        ]);
        expect(collision.dependencies['inventory-sdk']).toEqual([
          { source: 'inventory-sdk', target: 'inventory', type: 'implicit' },
        ]);
        expect(
          JSON.parse(
            (
              await nx([
                'show',
                'projects',
                '--affected',
                '--files',
                'inventory/buf.yaml',
                '--json',
              ])
            ).stdout,
          ),
        ).toContain('inventory-sdk');
        await expect(check()).rejects.toThrow(
          /inventory-sdk\/protobuf.codegen.json.*overlaps generated output/,
        );
        await expect(
          nx([
            'run',
            'inventory-sdk:codegen',
            '--excludeTaskDependencies',
            '--output-style=static',
          ]),
        ).rejects.toThrow(/overlaps generated output or staging/);
      } else {
        await expect(projects()).rejects.toThrow(
          /peer-sdk must retain the inferred/,
        );
      }

      await setContract('inventory-sdk', 'inventory');
      await setContract('peer-sdk', 'inventory');
      const repaired = await graph();
      expect(repaired.dependencies['inventory-sdk']).toEqual([
        { source: 'inventory-sdk', target: 'inventory', type: 'implicit' },
      ]);
      for (const name of ['inventory-sdk', 'peer-sdk'])
        expect(
          repaired.nodes[name].data.metadata.contractDiagnostics?.protobuf,
        ).toBeUndefined();
      await check();
    } finally {
      await removeWorkspace(workspace);
    }
  },
  120_000,
);

it('attributes malformed output defaults to their owner and keeps independently validated Protobuf links', async () => {
  const { workspace, nx, put, env } = await fixture(['protobuf'], true);
  try {
    await declareProtobufDependencies(put);
    for (const name of [
      'inventory',
      'sdk',
      'peer',
      'contracts',
      'tools',
      'node_modules/@bufbuild/buf',
    ])
      await mkdir(join(workspace, name), { recursive: true });
    // The stub supplies deterministic Buf outputs. Nx still runs the real
    // executor, checks ownership, hashes the tool, and restores from cache.
    const generator =
      'tools/protoc-gen-grpc-java' +
      (process.platform === 'win32' ? '.exe' : '');
    await put(generator, '');
    await chmod(join(workspace, generator), 0o755);
    env.PATH = join(workspace, 'tools') + delimiter + env.PATH;
    await put('node_modules/@bufbuild/buf/package.json', {
      name: '@bufbuild/buf',
      version: protobufBufVersion,
      bin: { buf: 'buf.cjs' },
    });
    await put(
      'node_modules/@bufbuild/buf/buf.cjs',
      `
      const fs = require('node:fs');
      const path = require('node:path');
      const [, , command, ...args] = process.argv;
      const output = args[args.indexOf('--output') + 1];
      if (command === '--version') console.log('${protobufBufVersion}');
      else if (command === 'build') fs.writeFileSync(output, 'fixture image');
      else if (command === 'generate') {
        const generated = path.join(output, 'generated');
        fs.mkdirSync(generated);
        fs.writeFileSync(path.join(generated, 'Inventory.java'),
          '// Generated by the protocol buffer compiler. DO NOT EDIT!');
      } else if (command !== 'lint') process.exitCode = 1;
    `,
    );
    await put('inventory/project.json', {
      name: 'inventory',
      metadata: { protobuf: { config: 'buf.yaml' } },
      targets: { status: { command: 'node --version' } },
    });
    await put('inventory/buf.yaml', 'version: v2');
    await put('sdk/project.json', { name: 'sdk' });
    await put('sdk/protobuf.codegen.json', {
      contract: 'inventory',
      config: 'buf.gen.yaml',
      generatedMode: 'ephemeral',
      outputDirectory: 'generated',
    });
    await put(
      'sdk/buf.gen.yaml',
      'version: v2\nplugins: [{local: protoc-gen-grpc-java, out: generated}]',
    );
    await put('contracts/project.json', {
      name: 'contracts',
      targets: {
        check: { executor: scope + 'protobuf:check-graph', cache: false },
      },
    });
    const configure = (targetDefaults: object = {}, onGraphError = 'report') =>
      put('nx.json', {
        neverConnectToCloud: true,
        plugins: [{ plugin: scope + 'protobuf', options: { onGraphError } }],
        targetDefaults,
      });
    const graph = async () =>
      JSON.parse((await nx(['graph', '--print'])).stdout).graph;
    const check = () => nx(['run', 'contracts:check', '--output-style=static']);
    const generate = (...extra: string[]) =>
      nx(['run', 'sdk:codegen', '--output-style=static', ...extra]);
    const hasLink = (g: Awaited<ReturnType<typeof graph>>) =>
      expect(g.dependencies.sdk).toContainEqual({
        source: 'sdk',
        target: 'inventory',
        type: 'implicit',
      });
    const outputs = ['{projectRoot}/../other'];
    await configure();
    await generate();
    const output = 'sdk/generated/Inventory.java';
    const outputPath = join(workspace, output);
    const generated = await readFile(outputPath, 'utf8');
    await rm(outputPath);
    expect((await generate()).stdout).toMatch(
      /sdk:codegen +\[(?:local cache|existing outputs match the cache, left as is)\]/,
    );
    expect(await readFile(outputPath, 'utf8')).toBe(generated);
    const priorOutput = generated + '\n// retained output\n';
    await put(output, priorOutput);
    const expectBlocked = async (message: RegExp) => {
      for (const extra of [[], ['--skip-nx-cache']]) {
        await expect(generate(...extra)).rejects.toThrow(message);
        expect(await readFile(outputPath, 'utf8')).toBe(priorOutput);
      }
    };
    for (const key of ['codegen', scope + 'protobuf:codegen']) {
      await configure({ [key]: { outputs } }, 'throw');
      await expect(nx(['show', 'projects'])).rejects.toThrow(
        /sdk:codegen output/,
      );
      await configure({ [key]: { outputs } });
      await nx(['show', 'projects']);
      const broken = await graph();
      hasLink(broken);
      expect(
        broken.nodes.inventory.data.metadata.contractDiagnostics?.protobuf,
      ).toBeUndefined();
      expect(
        broken.nodes.sdk.data.metadata.contractDiagnostics?.protobuf,
      ).toContainEqual(
        expect.objectContaining({
          file: 'sdk/protobuf.codegen.json',
          code: 'PROTOBUF_GRAPH_DEPENDENCY',
          message: expect.stringContaining('sdk:codegen output'),
        }),
      );
      await expect(check()).rejects.toThrow(
        /sdk\/protobuf.codegen.json.*sdk:codegen output/,
      );
      await expectBlocked(/PROTOBUF_GRAPH_DEPENDENCY.*sdk:codegen output/);
      await nx(['run', 'inventory:status']);
    }

    await put('peer/project.json', {
      name: 'peer',
      targets: {
        models: { executor: scope + 'openapi-go:codegen' },
        bundle: { executor: scope + 'asyncapi:bundle' },
      },
    });
    const peerDefaults = {
      [scope + 'openapi-go:codegen']: { outputs },
      [scope + 'asyncapi:bundle']: { outputs },
    };
    await configure(peerDefaults);
    const independent = await graph();
    hasLink(independent);
    for (const name of ['inventory', 'sdk'])
      expect(
        independent.nodes[name].data.metadata.contractDiagnostics?.protobuf,
      ).toBeUndefined();

    await configure({
      ...peerDefaults,
      [scope + 'openapi-go:codegen']: {
        outputs: [...outputs, '{workspaceRoot}/sdk/generated/**/*'],
      },
    });
    const colliding = await graph();
    hasLink(colliding);
    const overlap = /PROTOBUF_GRAPH_DEPENDENCY.*overlaps output.*peer:models/;
    await expect(check()).rejects.toThrow(overlap);
    await expectBlocked(overlap);

    await configure();
    await check();
    const repaired = await graph();
    hasLink(repaired);
    expect(
      repaired.nodes.sdk.data.metadata.contractDiagnostics?.protobuf,
    ).toBeUndefined();
  } finally {
    await removeWorkspace(workspace);
  }
}, 120_000);

it('reports overlapping generation targets on one Protobuf SDK and clears the report after repair', async () => {
  const { workspace, nx, put } = await fixture(['protobuf'], true);
  try {
    for (const name of ['inventory', 'sdk', 'contracts'])
      await mkdir(join(workspace, name));
    await put('nx.json', {
      neverConnectToCloud: true,
      plugins: [
        {
          plugin: scope + 'protobuf',
          options: { onGraphError: 'report', codegenTargetName: 'gen-proto' },
        },
      ],
    });
    await put('inventory/project.json', {
      name: 'inventory',
      metadata: { protobuf: { config: 'buf.yaml' } },
      targets: { status: { command: 'node --version' } },
    });
    await put('inventory/buf.yaml', 'version: v2');
    await put('contracts/project.json', {
      name: 'contracts',
      targets: {
        check: { executor: scope + 'protobuf:check-graph', cache: false },
      },
    });
    const setGoOutput = (outputs: string[]) =>
      put('sdk/project.json', {
        name: 'sdk',
        targets: {
          codegen: {
            executor: scope + 'openapi-go:codegen',
            outputs,
          },
        },
      });
    await setGoOutput(['{projectRoot}/generated']);
    const setProtobufOutput = async (outputDirectory: string) => {
      await put('sdk/protobuf.codegen.json', {
        contract: 'inventory',
        config: 'buf.gen.yaml',
        generatedMode: 'ephemeral',
        outputDirectory,
      });
      await put(
        'sdk/buf.gen.yaml',
        'version: v2\nplugins: [{local: protoc-gen-go, out: ' +
          JSON.stringify(outputDirectory) +
          '}]',
      );
    };
    const graph = async () =>
      JSON.parse((await nx(['graph', '--print'])).stdout).graph;
    const check = () => nx(['run', 'contracts:check', '--output-style=static']);
    await setProtobufOutput('proto');
    await check();

    for (const { protobuf, declarations, go } of [
      {
        protobuf: 'generated',
        declarations: [
          '{projectRoot}/generated',
          '{workspaceRoot}/sdk/generated',
        ],
        go: 'sdk/generated',
      },
      {
        protobuf: 'generated[v1]',
        declarations: ['{workspaceRoot}/sdk/generated[[]v1[]]/go/**/*'],
        go: 'sdk/generated[v1]/go',
      },
    ]) {
      await setGoOutput(declarations);
      await setProtobufOutput(protobuf);
      const conflicted = await graph();
      expect(
        conflicted.nodes.sdk.data.metadata.contractDiagnostics?.protobuf,
      ).toEqual([
        {
          plugin: scope + 'protobuf',
          project: 'sdk',
          file: 'sdk/protobuf.codegen.json',
          code: 'PROTOBUF_GRAPH_DEPENDENCY',
          message: expect.stringContaining(
            `Protobuf output "sdk/${protobuf}" overlaps output "${go}" from "sdk:codegen".`,
          ),
        },
      ]);
      expect(conflicted.dependencies.sdk).toContainEqual({
        source: 'sdk',
        target: 'inventory',
        type: 'implicit',
      });
      await expect(check()).rejects.toThrow(
        /PROTOBUF_GRAPH_DEPENDENCY.*sdk\/protobuf.codegen.json.*sdk:codegen.*Set a separate outputDirectory/,
      );
    }
    await nx(['run', 'inventory:status', '--output-style=static']);

    await setProtobufOutput('proto');
    await check();
    expect(
      (await graph()).nodes.sdk.data.metadata.contractDiagnostics?.protobuf,
    ).toBeUndefined();
  } finally {
    await removeWorkspace(workspace);
  }
}, 120_000);

it.each([false, true])(
  'diagnoses AsyncAPI generation target replacement (reverse=%s)',
  async (reverse) => {
    const { workspace, nx, put } = await fixture(
      ['asyncapi', 'protobuf'],
      !reverse,
    );
    try {
      // Nx resolves inferred external inputs from the lockfile before calling
      // the custom hasher that rejects unsafe generation.
      const dependencies = {
        [scope + 'asyncapi']: toolkitVersion,
        [scope + 'protobuf']: toolkitVersion,
        '@asyncapi/parser': '3.6.6',
        '@asyncapi/bundler': '1.1.1',
        '@stoplight/spectral-cli': '6.17.1',
      };
      const manifest = {
        name: 'graph-diagnostics-fixture',
        private: true,
        dependencies,
      };
      await put('package.json', manifest);
      await put('package-lock.json', {
        name: manifest.name,
        lockfileVersion: 3,
        packages: {
          '': manifest,
          ...Object.fromEntries(
            Object.entries(dependencies).map(([name, version]) => [
              'node_modules/' + name,
              { version },
            ]),
          ),
        },
      });
      // Deterministic protocol tools isolate the real Nx task cache, custom
      // hasher and output publication from third-party parser behavior.
      const tools = [
        [
          '@asyncapi/parser',
          'exports.Parser = class { parse() { return { document: {} }; } };',
        ],
        [
          '@asyncapi/bundler',
          'module.exports = async ([entry]) => ({ yml: () => require("node:fs").readFileSync(entry, "utf8") });',
        ],
        [
          '@stoplight/spectral-cli',
          'process.exitCode = process.argv[2] === "lint" ? 0 : 1;',
        ],
      ] as const;
      for (const [name, contents] of tools) {
        const directory = 'node_modules/' + name;
        await mkdir(join(workspace, directory), { recursive: true });
        await put(directory + '/package.json', {
          name,
          version: dependencies[name],
          main: 'tool.cjs',
          ...(name === '@stoplight/spectral-cli' && {
            bin: { spectral: 'tool.cjs' },
          }),
        });
        await put(directory + '/tool.cjs', contents);
      }
      await mkdir(join(workspace, 'template'));
      await put('template/parameters.schema.json', {
        type: 'object',
        properties: {},
        additionalProperties: false,
      });
      await put(
        'template/template.cjs',
        'module.exports = () => ({ "events.go": "package events\\n" });',
      );
      for (const name of ['events', 'inventory', 'sdk', 'contracts'])
        await mkdir(join(workspace, name));
      await put('events/project.json', {
        name: 'events',
        metadata: { asyncapi: { entry: 'api.yaml' } },
      });
      await put('events/api.yaml', 'asyncapi: 3.0.0');
      await put('inventory/project.json', {
        name: 'inventory',
        metadata: { protobuf: { config: 'buf.yaml' } },
      });
      await put('inventory/buf.yaml', 'version: v2');
      await put('sdk/project.json', { name: 'sdk' });
      await put('sdk/asyncapi.codegen.json', {
        contract: 'events',
        mode: 'template',
        template: 'template',
        generatedMode: 'ephemeral',
        outputDirectory: 'events-output',
      });
      const setProtobufOutput = async (outputDirectory: string) => {
        await put('sdk/protobuf.codegen.json', {
          contract: 'inventory',
          config: 'buf.gen.yaml',
          outputDirectory,
          generatedMode: 'ephemeral',
        });
        await put(
          'sdk/buf.gen.yaml',
          'version: v2\nplugins: [{local: protoc-gen-go, out: ' +
            outputDirectory +
            '}]',
        );
      };
      await setProtobufOutput('proto-output');
      await put('contracts/project.json', {
        name: 'contracts',
        targets: {
          check: { executor: scope + 'asyncapi:check-graph', cache: false },
        },
      });
      const configure = (
        codegenTargetName: string,
        onGraphError?: 'report',
        exclude?: string[],
      ) => {
        const plugins = [
          {
            plugin: scope + 'asyncapi',
            exclude,
            options: { onGraphError, codegenTargetName },
          },
          { plugin: scope + 'protobuf', options: { onGraphError: 'report' } },
        ];
        return put('nx.json', {
          neverConnectToCloud: true,
          plugins: reverse ? plugins.reverse() : plugins,
        });
      };
      const graph = async () =>
        JSON.parse((await nx(['graph', '--print'])).stdout).graph;
      const check = () =>
        nx(['run', 'contracts:check', '--output-style=static']);

      await configure('codegen', 'report');
      const conflicted = await graph();
      expect(conflicted.nodes.sdk.data.targets.codegen.executor).toBe(
        scope + (reverse ? 'asyncapi:codegen' : 'protobuf:codegen'),
      );
      const metadata = conflicted.nodes.sdk.data.metadata;
      const replacement = metadata?.contractDiagnostics?.asyncapi;
      if (reverse) {
        expect(replacement).toBeUndefined();
      } else {
        expect(replacement).toEqual([
          {
            plugin: scope + 'asyncapi',
            project: 'sdk',
            file: 'sdk/asyncapi.codegen.json',
            code: 'ASYNCAPI_GRAPH_DEPENDENCY',
            message: expect.stringContaining('sdk:codegen must retain'),
          },
        ]);
        await expect(check()).rejects.toThrow(replacement[0].message);
      }
      expect(metadata?.asyncapiCodegen).toBe(true);
      expect(conflicted.dependencies.sdk).toContainEqual({
        source: 'sdk',
        target: 'events',
        type: 'implicit',
      });
      await configure('gen-events', 'report');
      const generate = (...extra: string[]) =>
        nx(['run', 'sdk:gen-events', '--output-style=static', ...extra]);
      await generate();
      expect((await generate()).stdout).toMatch(
        /sdk:gen-events +\[local cache\]/,
      );
      const sentinel = 'sdk/events-output/events.go';
      const original =
        '// Code generated by @hao-nx-toolkit/asyncapi. DO NOT EDIT.\npackage events\n';
      expect(await readFile(join(workspace, sentinel), 'utf8')).toBe(original);
      const priorOutput = original + '// Existing generation output\n';
      await put(sentinel, priorOutput);
      await setProtobufOutput('events-output');
      const overlapping = await graph();
      expect(
        overlapping.nodes.sdk.data.metadata.contractDiagnostics.asyncapi,
      ).toEqual([
        expect.objectContaining({
          code: 'ASYNCAPI_GRAPH_DEPENDENCY',
          file: 'sdk/asyncapi.codegen.json',
          message: expect.stringContaining('sdk/events-output" overlaps'),
        }),
      ]);
      expect(overlapping.dependencies.sdk).toContainEqual({
        source: 'sdk',
        target: 'events',
        type: 'implicit',
      });
      for (const extra of [[], ['--skip-nx-cache']]) {
        await expect(generate(...extra)).rejects.toThrow(
          /ASYNCAPI_GRAPH_DEPENDENCY.*sdk\/events-output" overlaps/,
        );
        expect(await readFile(join(workspace, sentinel), 'utf8')).toBe(
          priorOutput,
        );
      }

      await setProtobufOutput('proto-output');
      await check();
      expect(
        (await graph()).nodes.sdk.data.metadata.contractDiagnostics?.asyncapi,
      ).toBeUndefined();
      await configure('codegen', 'report', ['sdk/**']);
      await check();
      const excluded = await graph();
      expect(excluded.nodes.sdk.data.metadata?.asyncapiCodegen).toBeUndefined();
      expect(
        excluded.dependencies.sdk.map(
          ({ target }: { target: string }) => target,
        ),
      ).toEqual(['inventory']);

      await configure('gen-events');
      const defaultPolicy = await graph();
      expect(defaultPolicy.nodes.sdk.data.metadata?.asyncapiCodegen).toBe(true);
    } finally {
      await removeWorkspace(workspace);
    }
  },
  120_000,
);

it.each([false, true])(
  'retains AsyncAPI references and reports with competing contract targets (reverse=%s)',
  async (reverse) => {
    const { workspace, nx, put } = await fixture(
      ['asyncapi', 'protobuf'],
      true,
    );
    try {
      for (const name of ['events', 'shared', 'contracts'])
        await mkdir(join(workspace, name));
      await put('events/project.json', {
        name: 'events',
        metadata: {
          asyncapi: { entry: 'api.yaml' },
          protobuf: { config: 'buf.yaml' },
        },
      });
      await put('events/buf.yaml', 'version: v2');
      await put(
        'events/api.yaml',
        [
          'asyncapi: 3.0.0',
          'components:',
          '  known: { $ref: ../shared/payload.yaml }',
          '  missing: { $ref: ./missing.yaml }',
        ].join('\n'),
      );
      await put('shared/project.json', {
        name: 'shared',
        targets: { status: { command: 'node --version' } },
      });
      await put('shared/payload.yaml', 'type: string');
      await put('contracts/project.json', {
        name: 'contracts',
        targets: {
          check: { executor: scope + 'asyncapi:check-graph', cache: false },
        },
      });
      const configure = (repair = false, exclude?: string[]) => {
        const plugins = [
          {
            plugin: scope + 'asyncapi',
            exclude,
            options: {
              onGraphError: 'report',
              ...(repair && {
                validateTargetName: 'validate-events',
                lintTargetName: 'lint-events',
                bundleTargetName: 'bundle-events',
                breakingTargetName: 'breaking-events',
              }),
            },
          },
          {
            plugin: scope + 'protobuf',
            options: {
              onGraphError: 'report',
              formatCheckTargetName: 'validate',
            },
          },
        ];
        return put('nx.json', {
          neverConnectToCloud: true,
          plugins: reverse ? plugins.reverse() : plugins,
        });
      };
      const graph = async () =>
        JSON.parse((await nx(['graph', '--print'])).stdout).graph;
      const errors = (result: Awaited<ReturnType<typeof graph>>) =>
        result.nodes.events.data.metadata.contractDiagnostics?.asyncapi;
      const check = () =>
        nx(['run', 'contracts:check', '--output-style=static']);

      await configure();
      const conflicted = await graph();
      for (const target of ['validate', 'lint', 'bundle', 'breaking']) {
        expect(conflicted.nodes.events.data.targets[target].executor).toBe(
          scope +
            (reverse
              ? 'asyncapi:' + target
              : 'protobuf:' +
                (target === 'validate' ? 'format-check' : target)),
        );
      }
      expect(conflicted.dependencies.events).toContainEqual({
        source: 'events',
        target: 'shared',
        type: 'implicit',
      });
      expect(errors(conflicted)).toContainEqual({
        plugin: scope + 'asyncapi',
        project: 'events',
        file: 'events/api.yaml',
        code: 'ASYNCAPI_GRAPH_INPUT',
        message: 'Missing AsyncAPI document "events/missing.yaml".',
      });
      const dependencyDiagnostic = expect.objectContaining({
        plugin: scope + 'asyncapi',
        project: 'events',
        file: 'events/api.yaml',
        code: 'ASYNCAPI_GRAPH_DEPENDENCY',
        message: expect.stringContaining('validateTargetName'),
      });
      if (!reverse) {
        expect(errors(conflicted)).toContainEqual(dependencyDiagnostic);
        const failed = check();
        await expect(failed).rejects.toThrow(
          /ASYNCAPI_GRAPH_DEPENDENCY.*validateTargetName/,
        );
        await expect(failed).rejects.toThrow(
          /ASYNCAPI_GRAPH_INPUT.*missing.yaml/,
        );
      }
      await nx(['run', 'shared:status', '--output-style=static']);

      await configure(false, ['events/**']);
      const excluded = await graph();
      expect(errors(excluded)).toBeUndefined();
      expect(excluded.dependencies.events).toEqual([]);
      await check();

      await configure(true);
      const renamed = await graph();
      expect(errors(renamed)).toHaveLength(1);
      await expect(check()).rejects.toThrow(
        /ASYNCAPI_GRAPH_INPUT.*missing.yaml/,
      );
      await put('events/missing.yaml', 'type: string');
      await check();
      expect(errors(await graph())).toBeUndefined();
    } finally {
      await removeWorkspace(workspace);
    }
  },
  120_000,
);
