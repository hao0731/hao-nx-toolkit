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
  addProjectConfiguration(tree, 'shipping-api', {
    root: 'contracts/shipping',
    metadata: { openapi: { entry: 'openapi.yaml' } },
  });
  const service = {
    name: 'shipping-service',
    root: 'apps/shipping',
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
  addProjectConfiguration(tree, 'shipping-service', service);
  const graph: ProjectGraph = {
    nodes: {
      'shipping-service': {
        name: 'shipping-service',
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
  const options = { contract: 'shipping-api', consumer: 'shipping-service' };
  await serverGenerator(tree, options);

  const dependency = {
    projects: ['shipping-api-server-go'],
    target: 'generate-go',
    params: 'ignore',
  };
  const output = {
    dependentTasksOutputFiles:
      'libs/generated/go/shipping-api-server-go/generated/server.gen.go',
  };
  expect(readJson(tree, 'apps/shipping/project.json')).toMatchObject({
    implicitDependencies: ['shipping-api-server-go'],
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
  await serverGenerator(tree, { contract: 'shipping-api' });
  graph.dependencies['shipping-service'] = [
    {
      source: 'shipping-service',
      target: 'shipping-api-server-go',
      type: 'static',
    },
  ];
  await serverGenerator(tree, {
    contract: 'shipping-api',
    consumer: 'shipping-service',
  });
  const config = readJson(tree, 'apps/shipping/project.json');
  expect(config.implicitDependencies).toBeUndefined();
  expect(config.targets.build.dependsOn).toContainEqual({
    projects: ['shipping-api-server-go'],
    target: 'generate-go',
    params: 'ignore',
  });
});

it('rejects a missing consumer target before adding the generated project or changing the consumer', async () => {
  const { tree, graph } = fixture();
  delete graph.nodes['shipping-service'].data.targets?.test;
  const changes = tree.listChanges();
  await expect(
    serverGenerator(tree, {
      contract: 'shipping-api',
      consumer: 'shipping-service',
    }),
  ).rejects.toThrow(/shipping-service.*has no target "test"/);
  expect(tree.listChanges()).toEqual(changes);
});

it('rejects a dependency cycle through the generated project contract without writing', async () => {
  const { tree, graph } = fixture();
  graph.dependencies['shipping-api'] = [
    { source: 'shipping-api', target: 'shipping-service', type: 'implicit' },
  ];
  const changes = tree.listChanges();
  await expect(
    serverGenerator(tree, {
      contract: 'shipping-api',
      consumer: 'shipping-service',
    }),
  ).rejects.toThrow(/project dependency cycle/);
  expect(tree.listChanges()).toEqual(changes);
});

it('rejects a package manifest Nx does not use for the inferred consumer', async () => {
  const { tree } = fixture();
  tree.delete('apps/shipping/project.json');
  writeJson(tree, 'apps/shipping/package.json', {
    name: 'internal-tooling',
    scripts: { build: 'different-build' },
  });
  const changes = tree.listChanges();
  await expect(
    serverGenerator(tree, {
      contract: 'shipping-api',
      consumer: 'shipping-service',
    }),
  ).rejects.toThrow(/apps\/shipping\/package.json.*resolved consumer/);
  expect(tree.listChanges()).toEqual(changes);
});

const generated = 'shipping-api-server-go';
const generatedRoot = `libs/generated/go/${generated}`;
const consumerFile = 'apps/shipping/project.json';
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
      contract: 'shipping-api',
      consumer: 'shipping-service',
      generatedMode: 'ephemeral',
    });

    const connected = readJson(tree, consumerFile);
    if (previous === 'legacy') delete connected.metadata;
    if (previous === 'managed') {
      connected.targets.build.dependsOn.push('verify-inputs');
      connected.targets.build.inputs.push({ env: 'GOFLAGS' });
    }
    writeJson(tree, consumerFile, connected);
    const consumer = graph.nodes['shipping-service'].data;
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
      'package: shipping_api_server_go\noutput: generated/shipping [v2].go\n',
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

const reconnectOptions = { consumer: 'shipping-service', generated };
it('reconnects a consumer after codegen and its ignored output file are renamed', async () => {
  await withRenamedConnection(async ({ tree }, before) => {
    await connectGenerator(tree, reconnectOptions);
    const dependency = {
      projects: [generated],
      target: 'generate-go',
      params: 'ignore',
    };
    const output = {
      dependentTasksOutputFiles: `${generatedRoot}/generated/shipping [[]v2[]].go`,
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
      /shipping-service:build.*dependsOn.*"target":"codegen".*rerun connect/,
    );
    expect(tree.listChanges()).toEqual(changes);
  }, 'legacy');
});

it('keeps a manually authored prerequisite when it cannot prove the generator owns it', async () => {
  await withRenamedConnection(async ({ tree }) => {
    const changes = tree.listChanges();
    await expect(connectGenerator(tree, reconnectOptions)).rejects.toThrow(
      /shipping-service:build.*dependsOn.*"target":"codegen".*rerun connect/,
    );
    expect(tree.listChanges()).toEqual(changes);
  }, 'authored');
});

it('checks the consumer configuration before writing any Go scaffold files', async () => {
  const { tree } = fixture();
  tree.write('.nxignore', '/apps/shipping/project.json\n');
  const before = tree.listChanges();
  await expect(
    serverGenerator(tree, {
      contract: 'shipping-api',
      consumer: 'shipping-service',
    }),
  ).rejects.toThrow(/apps\/shipping\/project.json.*ignored by Nx/);
  expect(tree.listChanges()).toEqual(before);
});
