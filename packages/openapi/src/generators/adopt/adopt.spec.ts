import {
  createProjectGraphAsync,
  readJson,
  writeJson,
  type ProjectGraph,
} from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { beforeEach, expect, it, vi } from 'vitest';
import adopt from './adopt';

vi.mock('@nx/devkit', async (load) => ({
  ...(await load<typeof import('@nx/devkit')>()),
  createProjectGraphAsync: vi.fn(),
}));

const directory = 'services/auth/api';
const name = 'auth-api';
const entry = 'swagger.yml';
const opts = { name, directory, entry };
const specification =
  'openapi: 3.0.3\ninfo: { title: Auth, version: 1.0.0 }\npaths: {}\n';

function fixture() {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, 'nx.json', {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/openapi',
        options: { lintTargetName: 'verify-api' },
      },
    ],
  });
  tree.write(`${directory}/${entry}`, specification);
  return tree;
}

beforeEach(() =>
  vi
    .mocked(createProjectGraphAsync)
    .mockResolvedValue({ nodes: {}, dependencies: {} }),
);

it('preserves existing project settings, the contract bytes and the rules on adoption and repeat', async () => {
  const tree = fixture();
  const project = {
    name,
    root: directory,
    tags: ['team:auth'],
    metadata: { owner: 'auth' },
    targets: { test: { command: 'go test ./...' } },
  };
  const rules =
    '# Retain this comment and exact content\nrules:\n  operation-operationId: error\n';
  writeJson(tree, `${directory}/project.json`, project);
  tree.write(`${directory}/redocly.yml`, rules);
  await adopt(tree, opts);
  expect(readJson(tree, `${directory}/project.json`)).toEqual({
    ...project,
    metadata: {
      owner: 'auth',
      openapi: { entry, redoclyConfig: 'redocly.yml' },
    },
  });
  expect(tree.read(`${directory}/${entry}`, 'utf8')).toBe(specification);
  expect(tree.read(`${directory}/redocly.yml`, 'utf8')).toBe(rules);
  const before = tree.listChanges();
  await adopt(tree, opts);
  expect(tree.listChanges()).toEqual(before);
});

it('registers a standalone spec with a default Redocly config', async () => {
  const tree = fixture();
  await adopt(tree, opts);
  expect(readJson(tree, `${directory}/project.json`)).toMatchObject({
    name,
    metadata: { openapi: { entry, redoclyConfig: 'redocly.yaml' } },
  });
  expect(tree.read(`${directory}/redocly.yaml`, 'utf8')).toContain(
    'recommended',
  );
  expect(tree.read(`${directory}/${entry}`, 'utf8')).toBe(specification);
});

it('refuses to overwrite an inferred target and suggests renaming the specific Core option', async () => {
  const tree = fixture();
  const graph: ProjectGraph = {
    nodes: {
      [name]: {
        name,
        type: 'lib',
        data: {
          root: directory,
          targets: { 'verify-api': { executor: 'nx:run-commands' } },
        },
      },
    },
    dependencies: {},
  };
  vi.mocked(createProjectGraphAsync).mockResolvedValue(graph);
  const before = tree.listChanges();
  await expect(adopt(tree, opts)).rejects.toThrow(
    /conflicting target "verify-api".*lintTargetName/,
  );
  expect(tree.listChanges()).toEqual(before);
});

it('refuses to adopt outside the project or replace an already adopted entry', async () => {
  const tree = fixture();
  await adopt(tree, opts);
  tree.write(`${directory}/another.yaml`, specification);
  const before = tree.listChanges();
  await expect(
    adopt(tree, { ...opts, entry: '../swagger.yml' }),
  ).rejects.toThrow(/--entry/);
  await expect(adopt(tree, { ...opts, entry: 'another.yaml' })).rejects.toThrow(
    /different metadata.openapi paths/,
  );
  expect(tree.listChanges()).toEqual(before);
});

it('preserves a referenced specification that would overlap the adopted bundle', async () => {
  const tree = fixture();
  const directory = 'services/auth-api';
  const fragment = `${directory}/openapi.yaml`;
  writeJson(tree, 'nx.json', {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/openapi',
        options: { bundleDirectory: 'services', bundleTargetName: 'assemble' },
      },
    ],
  });
  tree.write(
    `${directory}/${entry}`,
    specification +
      'components: { schemas: { Token: { $ref: "./openapi.yaml" } } }\n',
  );
  tree.write(fragment, 'type: string\n');
  const before = tree.listChanges();

  await expect(adopt(tree, { ...opts, directory })).rejects.toThrow(
    /auth-api:assemble.*services\/auth-api\/openapi.yaml.*bundleDirectory/,
  );
  expect(tree.listChanges()).toEqual(before);
});
