import {
  addProjectConfiguration,
  createProjectGraphAsync,
  readJson,
  writeJson,
  type ProjectGraph,
  type TargetConfiguration,
} from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import connectGenerator from './connect';
import serverGenerator from '../server/server';

vi.mock('@nx/devkit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nx/devkit')>()),
  createProjectGraphAsync: vi.fn(),
}));

function fixture() {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/openapi-go',
        options: { codegenTargetName: 'generate-go' },
      },
    ],
    targetDefaults: { test: { dependsOn: ['prepare'], inputs: ['default'] } },
  });
  addProjectConfiguration(tree, 'auth-api', {
    root: 'contracts/auth',
    metadata: { openapi: { entry: 'openapi.yaml' } },
  });
  const service = {
    name: 'auth-service',
    root: 'apps/auth',
    targets: {
      build: {
        executor: 'nx:run-commands',
        options: { command: 'go build ./...' },
        inputs: ['production'],
      },
      test: {
        executor: 'nx:run-commands',
        options: { command: 'go test ./...' },
      },
    },
  };
  addProjectConfiguration(tree, 'auth-service', service);
  const graph: ProjectGraph = {
    nodes: {
      'auth-service': {
        name: 'auth-service',
        type: 'app',
        data: {
          ...service,
          targets: {
            ...service.targets,
            test: {
              ...service.targets.test,
              dependsOn: ['prepare'],
              inputs: ['default'],
            },
          },
        },
      },
    },
    dependencies: {},
  };
  vi.mocked(createProjectGraphAsync).mockResolvedValue(graph);
  return { tree, graph };
}

it('connects the generated server to its consumer while retaining authored and inherited target settings', async () => {
  const { tree } = fixture();
  const options = { contract: 'auth-api', consumer: 'auth-service' };
  await serverGenerator(tree, options);

  const dependency = {
    projects: ['auth-api-server-go'],
    target: 'generate-go',
    params: 'ignore',
  };
  const output = {
    dependentTasksOutputFiles:
      'libs/generated/go/auth-api-server-go/generated/server.gen.go',
  };
  expect(readJson(tree, 'apps/auth/project.json')).toMatchObject({
    implicitDependencies: ['auth-api-server-go'],
    targets: {
      build: {
        executor: 'nx:run-commands',
        options: { command: 'go build ./...' },
        dependsOn: ['...', dependency],
        inputs: ['production', output],
      },
      test: {
        executor: 'nx:run-commands',
        options: { command: 'go test ./...' },
        dependsOn: ['...', dependency],
        inputs: ['...', output],
      },
    },
  });
  const changes = tree.listChanges();
  await serverGenerator(tree, options);
  expect(tree.listChanges()).toEqual(changes);
});

it('preserves an existing project edge to the generated package', async () => {
  const { tree, graph } = fixture();
  await serverGenerator(tree, { contract: 'auth-api' });
  graph.dependencies['auth-service'] = [
    { source: 'auth-service', target: 'auth-api-server-go', type: 'static' },
  ];
  await serverGenerator(tree, {
    contract: 'auth-api',
    consumer: 'auth-service',
  });
  const config = readJson(tree, 'apps/auth/project.json');
  expect(config.implicitDependencies).toBeUndefined();
  expect(config.targets.build.dependsOn).toContainEqual({
    projects: ['auth-api-server-go'],
    target: 'generate-go',
    params: 'ignore',
  });
});

it('rejects a missing consumer target before adding the generated project or changing the consumer', async () => {
  const { tree, graph } = fixture();
  delete graph.nodes['auth-service'].data.targets?.test;
  const changes = tree.listChanges();
  await expect(
    serverGenerator(tree, { contract: 'auth-api', consumer: 'auth-service' }),
  ).rejects.toThrow(/auth-service.*has no target "test"/);
  expect(tree.listChanges()).toEqual(changes);
});

it('rejects a dependency cycle through the generated project contract without writing', async () => {
  const { tree, graph } = fixture();
  graph.dependencies['auth-api'] = [
    { source: 'auth-api', target: 'auth-service', type: 'implicit' },
  ];
  const changes = tree.listChanges();
  await expect(
    serverGenerator(tree, { contract: 'auth-api', consumer: 'auth-service' }),
  ).rejects.toThrow(/project dependency cycle/);
  expect(tree.listChanges()).toEqual(changes);
});

it('rejects a package manifest Nx does not use for the inferred consumer', async () => {
  const { tree } = fixture();
  tree.delete('apps/auth/project.json');
  writeJson(tree, 'apps/auth/package.json', {
    name: 'internal-tooling',
    scripts: { build: 'different-build' },
  });
  const changes = tree.listChanges();
  await expect(
    serverGenerator(tree, { contract: 'auth-api', consumer: 'auth-service' }),
  ).rejects.toThrow(/apps\/auth\/package.json.*resolved consumer/);
  expect(tree.listChanges()).toEqual(changes);
});

const generated = 'auth-api-server-go';
const generatedRoot = `libs/generated/go/${generated}`;
const consumerFile = 'apps/auth/project.json';
const originalDependency = {
  projects: [generated],
  target: 'codegen',
  params: 'ignore',
};
const originalOutput = {
  dependentTasksOutputFiles: `${generatedRoot}/generated/server.gen.go`,
};

async function withRenamedConnection(
  test: (
    context: ReturnType<typeof fixture>,
    before: { targets: { build: TargetConfiguration } },
  ) => Promise<void>,
  previous: 'managed' | 'authored' | 'legacy' = 'managed',
) {
  const context = fixture();
  const { tree, graph } = context;
  const root = mkdtempSync(join(tmpdir(), 'openapi-go-connect-'));
  Object.assign(tree, { root });
  try {
    writeJson(tree, 'nx.json', { plugins: ['@hao-nx-toolkit/openapi-go'] });
    const before = readJson(tree, consumerFile);
    before.targets.build.dependsOn = ['prepare'];
    before.targets.build.inputs.push({
      dependentTasksOutputFiles: 'tools/generated/version.txt',
    });
    if (previous === 'authored') {
      before.targets.build.dependsOn.push(originalDependency);
      before.targets.build.inputs.push(originalOutput);
    }
    writeJson(tree, consumerFile, before);
    await serverGenerator(tree, {
      contract: 'auth-api',
      consumer: 'auth-service',
      generatedMode: 'ephemeral',
    });

    const connected = readJson(tree, consumerFile);
    if (previous === 'legacy') delete connected.metadata;
    if (previous === 'managed') {
      connected.targets.build.dependsOn.push('verify-inputs');
      connected.targets.build.inputs.push({ env: 'GOFLAGS' });
    }
    writeJson(tree, consumerFile, connected);
    const consumer = graph.nodes['auth-service'].data;
    consumer.targets = {
      ...connected.targets,
      test: {
        ...connected.targets.test,
        dependsOn: ['prepare', ...connected.targets.test.dependsOn.slice(1)],
        inputs: ['default', ...connected.targets.test.inputs.slice(1)],
      },
    };
    mkdirSync(join(root, generatedRoot), { recursive: true });
    writeFileSync(
      join(root, generatedRoot, 'openapi-go.json'),
      tree.read(`${generatedRoot}/openapi-go.json`, 'utf8') ?? '',
    );
    writeFileSync(
      join(root, generatedRoot, 'oapi-codegen.yaml'),
      'package: auth_api_server_go\noutput: generated/auth [v2].go\n',
    );
    writeJson(tree, 'nx.json', {
      plugins: [
        {
          plugin: '@hao-nx-toolkit/openapi-go',
          options: { codegenTargetName: 'generate-go' },
        },
      ],
    });
    graph.nodes[generated] = {
      name: generated,
      type: 'lib',
      data: {
        root: generatedRoot,
        targets: {
          'generate-go': { executor: '@hao-nx-toolkit/openapi-go:codegen' },
        },
      },
    };
    await test(context, before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const reconnectOptions = { consumer: 'auth-service', generated };
it('reconnects a consumer after codegen and its ignored output file are renamed', async () => {
  await withRenamedConnection(async ({ tree }, before) => {
    await connectGenerator(tree, reconnectOptions);
    const dependency = {
      projects: [generated],
      target: 'generate-go',
      params: 'ignore',
    };
    const output = {
      dependentTasksOutputFiles: `${generatedRoot}/generated/auth [[]v2[]].go`,
    };
    const after = readJson(tree, consumerFile);
    expect(after.targets.build).toEqual({
      ...before.targets.build,
      dependsOn: ['prepare', dependency, 'verify-inputs'],
      inputs: [
        ...(before.targets.build.inputs ?? []),
        output,
        { env: 'GOFLAGS' },
      ],
    });
    expect(after.targets.test.dependsOn).toEqual(['...', dependency]);
    expect(after.targets.test.inputs).toEqual(['...', output]);
    const changes = tree.listChanges();
    await connectGenerator(tree, reconnectOptions);
    expect(tree.listChanges()).toEqual(changes);
  });
});

it('leaves a legacy connection intact and identifies obsolete entries that cannot be attributed safely', async () => {
  await withRenamedConnection(async ({ tree }) => {
    const changes = tree.listChanges();
    await expect(connectGenerator(tree, reconnectOptions)).rejects.toThrow(
      /auth-service:build.*dependsOn.*"target":"codegen".*rerun connect/,
    );
    expect(tree.listChanges()).toEqual(changes);
  }, 'legacy');
});

it('keeps a manually authored prerequisite when it cannot prove the generator owns it', async () => {
  await withRenamedConnection(async ({ tree }) => {
    const changes = tree.listChanges();
    await expect(connectGenerator(tree, reconnectOptions)).rejects.toThrow(
      /auth-service:build.*dependsOn.*"target":"codegen".*rerun connect/,
    );
    expect(tree.listChanges()).toEqual(changes);
  }, 'authored');
});

it('checks the consumer configuration before writing any Go scaffold files', async () => {
  const { tree } = fixture();
  tree.write('.nxignore', '/apps/auth/project.json\n');
  const before = tree.listChanges();
  await expect(
    serverGenerator(tree, {
      contract: 'auth-api',
      consumer: 'auth-service',
    }),
  ).rejects.toThrow(/apps\/auth\/project.json.*ignored by Nx/);
  expect(tree.listChanges()).toEqual(before);
});
