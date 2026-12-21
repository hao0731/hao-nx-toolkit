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

const directory = 'services/shipping/api';
const name = 'shipping-api';
const entry = 'swagger.yml';
const opts = { name, directory, entry };
const specification =
  'openapi: 3.0.3\ninfo: { title: Shipping, version: 1.0.0 }\npaths: {}\n';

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
    tags: ['team:shipping'],
    metadata: { owner: 'shipping' },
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
      owner: 'shipping',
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
  expect(readJson(tree, `${directory}/project.json`)).not.toHaveProperty(
    'tags',
  );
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
  const directory = 'services/shipping-api';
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
      'components: { schemas: { PostalCode: { $ref: "./openapi.yaml" } } }\n',
  );
  tree.write(fragment, 'type: string\n');
  const before = tree.listChanges();

  await expect(adopt(tree, { ...opts, directory })).rejects.toThrow(
    /shipping-api:assemble.*services\/shipping-api\/openapi.yaml.*bundleDirectory/,
  );
  expect(tree.listChanges()).toEqual(before);
});

it('rejects a missing referenced source before writing adoption files', async () => {
  const tree = fixture();
  tree.write(
    `${directory}/${entry}`,
    specification +
      'components: { schemas: { PostalCode: { $ref: "./missing.yaml" } } }\n',
  );
  const before = tree.listChanges();

  await expect(adopt(tree, opts)).rejects.toThrow(
    /swagger.yml.*missing.yaml.*existing file/,
  );
  expect(tree.listChanges()).toEqual(before);
});

it('requires a declared project dependency for a reachable shared source', async () => {
  const tree = fixture();
  const project = `${directory}/project.json`;
  writeJson(tree, project, { name });
  writeJson(tree, 'services/shared/project.json', { name: 'shared' });
  tree.write('services/shared/postal-code.yaml', 'type: string\n');
  tree.write(
    `${directory}/${entry}`,
    specification +
      'components: { schemas: { PostalCode: { $ref: "../../shared/postal-code.yaml" } } }\n',
  );
  const before = tree.listChanges();

  await expect(adopt(tree, opts)).rejects.toThrow(
    /services\/shared\/postal-code.yaml.*implicitDependencies.*shared/,
  );
  expect(tree.listChanges()).toEqual(before);

  writeJson(tree, project, { name, implicitDependencies: ['shared'] });
  await adopt(tree, opts);
  expect(readJson(tree, project)).toMatchObject({
    implicitDependencies: ['shared'],
    metadata: { openapi: { entry, redoclyConfig: 'redocly.yaml' } },
  });
});

it('rejects a prospective bundle within an existing target output before adoption writes', async () => {
  const tree = fixture();
  writeJson(tree, 'nx.json', {
    plugins: [
      {
        plugin: '@hao-nx-toolkit/openapi',
        options: {
          bundleDirectory: 'libs/client',
          bundleTargetName: 'assemble',
        },
      },
    ],
  });
  vi.mocked(createProjectGraphAsync).mockResolvedValue({
    nodes: {
      client: {
        name: 'client',
        type: 'lib',
        data: {
          root: 'libs/client',
          targets: { produce: { outputs: [`{projectRoot}/${name}/**/*`] } },
        },
      },
    },
    dependencies: {},
  });
  const before = tree.listChanges();

  await expect(adopt(tree, opts)).rejects.toThrow(
    /libs\/client\/shipping-api\/openapi.yaml.*client:produce.*bundleDirectory/,
  );
  expect(tree.listChanges()).toEqual(before);
});

it('rejects adoption when an authored bundle target removes its required lint dependency', async () => {
  const tree = fixture();
  writeJson(tree, `${directory}/project.json`, {
    name,
    targets: { bundle: { dependsOn: [] } },
  });
  const before = tree.listChanges();

  await expect(adopt(tree, opts)).rejects.toThrow(
    /shipping-api:bundle must depend directly on shipping-api:verify-api.*dependsOn/,
  );
  expect(tree.listChanges()).toEqual(before);
});

it('rejects an ignored default configuration before writing any adoption files', async () => {
  const tree = fixture();
  tree.write('.nxignore', `/${directory}/redocly.yaml\n`);
  const before = tree.listChanges();

  await expect(adopt(tree, opts)).rejects.toThrow(
    /services\/shipping\/api\/redocly.yaml.*ignore/,
  );
  expect(tree.listChanges()).toEqual(before);
});

it('applies nested ignore rules with Nx-specific rules taking precedence over Git patterns', async () => {
  const tree = fixture();
  tree.write('services/shipping/.gitignore', '/api/redocly.yaml\n');
  tree.write('services/shipping/api/.nxignore', 'redocly.yaml\n');
  tree.write('services/shipping/api/.gitignore', '!redocly.yaml\n');
  const before = tree.listChanges();

  await expect(adopt(tree, opts)).rejects.toThrow(
    /services\/shipping\/api\/redocly.yaml.*ignore/,
  );
  expect(tree.listChanges()).toEqual(before);

  tree.write(
    'services/shipping/api/.nxignore',
    'redocly.yaml\n!redocly.yaml\n',
  );
  await adopt(tree, opts);
  expect(tree.read(`${directory}/redocly.yaml`, 'utf8')).toContain(
    'recommended',
  );
});
