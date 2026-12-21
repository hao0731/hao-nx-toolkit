import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readProjectConfiguration, writeJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import contractGenerator from './contract';

const root = 'contracts/openapi/shipping-api';

describe('OpenAPI contract generator', () => {
  it('creates a single YAML contract project with the default title and versions', async () => {
    const tree = createTreeWithEmptyWorkspace();

    await contractGenerator(tree, { name: 'shipping-api', layout: 'single' });

    expect(readProjectConfiguration(tree, 'shipping-api')).not.toHaveProperty(
      'tags',
    );
    expect(readProjectConfiguration(tree, 'shipping-api')).toMatchObject({
      root,
      projectType: 'library',
      metadata: {
        openapi: { entry: 'openapi.yaml', redoclyConfig: 'redocly.yaml' },
      },
    });
    expect(
      parse(tree.read(`${root}/openapi.yaml`, 'utf-8') ?? ''),
    ).toMatchObject({
      openapi: '3.0.3',
      info: { title: 'shipping-api', version: '1.0.0' },
      paths: { '/status': { get: { operationId: 'getStatus' } } },
    });
    expect(parse(tree.read(`${root}/redocly.yaml`, 'utf-8') ?? '')).toEqual({
      extends: ['recommended'],
    });
    expect(tree.children(root).sort()).toEqual([
      'openapi.yaml',
      'project.json',
      'redocly.yaml',
    ]);
  });
  it('refuses to scaffold an entry at the configured bundle output', async () => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'nx.json', {
      plugins: [
        {
          plugin: '@hao-nx-toolkit/openapi',
          options: { bundleDirectory: 'contracts/openapi' },
        },
      ],
    });
    const before = tree.listChanges();

    await expect(
      contractGenerator(tree, { name: 'shipping-api' }),
    ).rejects.toThrow(
      /shipping-api:bundle.*contracts\/openapi\/shipping-api\/openapi.yaml.*bundleDirectory/,
    );
    expect(tree.listChanges()).toEqual(before);
  });

  it('defaults to a modular contract with local path, parameter, response, and schema documents', async () => {
    const tree = createTreeWithEmptyWorkspace();
    await contractGenerator(tree, { name: 'shipping-api' });

    function read(file: string) {
      return parse(tree.read(`${root}/${file}`, 'utf-8') ?? '');
    }

    expect(read('openapi.yaml').paths['/status']).toEqual({
      $ref: './paths/status.yaml',
    });
    expect(read('paths/status.yaml').get).toMatchObject({
      parameters: [{ $ref: '../parameters/verbose.yaml' }],
      responses: { '200': { $ref: '../responses/status.yaml' } },
    });
    expect(read('parameters/verbose.yaml')).toMatchObject({
      name: 'verbose',
      in: 'query',
      schema: { type: 'boolean' },
    });
    expect(read('responses/status.yaml')).toMatchObject({
      content: {
        'application/json': { schema: { $ref: '../schemas/status.yaml' } },
      },
    });
    expect(read('schemas/status.yaml')).toMatchObject({
      type: 'object',
      required: ['status'],
      properties: { status: { type: 'string' } },
    });
  });
  it('uses JSON for the entry and every fragment when requested', async () => {
    const tree = createTreeWithEmptyWorkspace();
    const options = { name: 'shipping-api', format: 'json' as const };
    await contractGenerator(tree, options);

    expect(
      readProjectConfiguration(tree, 'shipping-api').metadata?.openapi,
    ).toEqual({ entry: 'openapi.json', redoclyConfig: 'redocly.yaml' });
    const files = [
      'openapi.json',
      'paths/status.json',
      'parameters/verbose.json',
      'responses/status.json',
      'schemas/status.json',
    ].map((file) => JSON.parse(tree.read(`${root}/${file}`, 'utf-8') ?? ''));
    expect(files[0].paths['/status'].$ref).toBe('./paths/status.json');
    expect(files[1].get.responses['200'].$ref).toBe('../responses/status.json');
    expect(files[3].content['application/json'].schema.$ref).toBe(
      '../schemas/status.json',
    );
    expect(files[4].properties.status.type).toBe('string');
    expect(tree.exists(`${root}/redocly.yaml`)).toBe(true);
  });
  it('honors an explicit project directory, title, versions, and extra tags', async () => {
    const tree = createTreeWithEmptyWorkspace();
    const options = {
      name: 'shipping-api',
      directory: 'contracts\\shared specs\\shipping',
      title: 'Shipping: Public API',
      apiVersion: '4.2.0',
      specVersion: '3.0.2',
      tags: 'scope:shipping, protocol:openapi, scope:shipping, ',
    };
    await contractGenerator(tree, options);

    expect(readProjectConfiguration(tree, 'shipping-api')).toMatchObject({
      root: 'contracts/shared specs/shipping',
      tags: ['scope:shipping', 'protocol:openapi'],
    });
    expect(
      parse(
        tree.read('contracts/shared specs/shipping/openapi.yaml', 'utf-8') ??
          '',
      ),
    ).toMatchObject({
      openapi: '3.0.2',
      info: { title: 'Shipping: Public API', version: '4.2.0' },
    });
    expect(tree.exists(`${root}/openapi.yaml`)).toBe(false);
  });
  it('leaves an identical scaffold and its unrelated files unchanged when rerun', async () => {
    const tree = createTreeWithEmptyWorkspace();
    const options = { name: 'shipping-api' };
    await contractGenerator(tree, options);
    tree.write(`${root}/README.md`, '# Shipping');
    const changes = tree.listChanges();

    await contractGenerator(tree, options);

    expect(tree.listChanges()).toEqual(changes);
  });
  it('reports a conflicting Redocly config before writing any scaffold files', async () => {
    const tree = createTreeWithEmptyWorkspace();
    const file = `${root}/redocly.yaml`;
    tree.write(file, 'extends: [minimal]');
    const changes = tree.listChanges();

    await expect(
      contractGenerator(tree, { name: 'shipping-api' }),
    ).rejects.toThrow(/redocly.yaml.*already exists/);
    expect(tree.listChanges()).toEqual(changes);
  });
  it('rejects a project name in use at a different root without writing files', async () => {
    const tree = createTreeWithEmptyWorkspace();
    await contractGenerator(tree, {
      name: 'shipping-api',
      directory: 'old/shipping',
    });
    const changes = tree.listChanges();

    await expect(
      contractGenerator(tree, { name: 'shipping-api' }),
    ).rejects.toThrow(/shipping-api.*already exists.*old\/shipping/);
    expect(tree.listChanges()).toEqual(changes);
  });
  it('rejects a directory that resolves outside the workspace through a symbolic link', async () => {
    const temporary = mkdtempSync(join(tmpdir(), 'nx-openapi-contract-'));
    try {
      const tree = createTreeWithEmptyWorkspace();
      tree.root = join(temporary, 'workspace');
      const outside = join(temporary, 'outside');
      mkdirSync(tree.root);
      mkdirSync(outside);
      symlinkSync(outside, join(tree.root, 'escape'), 'junction');
      const before = tree.listChanges();

      await expect(
        contractGenerator(tree, {
          name: 'shipping-api',
          directory: 'escape/api',
        }),
      ).rejects.toThrow(/directory.*outside/);
      expect(tree.listChanges()).toEqual(before);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });
  it('rejects an unsupported OpenAPI version before writing any files', async () => {
    const tree = createTreeWithEmptyWorkspace();
    const before = tree.listChanges();

    await expect(
      contractGenerator(tree, { name: 'shipping-api', specVersion: '3.1.0' }),
    ).rejects.toThrow(/specVersion.*3\.0/);
    expect(tree.listChanges()).toEqual(before);
  });
});
