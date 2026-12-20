import {
  addProjectConfiguration,
  createProjectGraphAsync,
  readJson,
  writeJson,
  type ProjectGraph,
} from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { expect, it, vi } from 'vitest';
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
