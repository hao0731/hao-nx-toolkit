import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addProjectConfiguration, getProjects, readJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import serverGenerator from './server';

function workspace() {
  const tree = createTreeWithEmptyWorkspace();
  addProjectConfiguration(tree, 'shipping-api', {
    root: 'contracts/shipping',
    projectType: 'library',
    metadata: { openapi: { entry: 'openapi.yaml' } },
  });
  tree.write(
    'contracts/shipping/openapi.yaml',
    `openapi: 3.0.3
info: { title: Shipping API, version: 1.0.0 }
paths:
  /quotes:
    get:
      operationId: listQuotes
      responses:
        '204': { description: OK }
`,
  );
  return tree;
}

const root = 'libs/generated/go/shipping-api-server-go';

function config(tree: ReturnType<typeof workspace>, directory = root) {
  return parse(tree.read(`${directory}/oapi-codegen.yaml`, 'utf-8') ?? '');
}

describe('OpenAPI Go server generator', () => {
  it('scaffolds a committed strict chi library with a native Go configuration', async () => {
    const tree = workspace();
    await serverGenerator(tree, { contract: 'shipping-api' });

    expect(getProjects(tree).get('shipping-api-server-go')).toMatchObject({
      root,
      projectType: 'library',
    });
    expect(readJson(tree, `${root}/openapi-go.json`)).toEqual({
      contract: 'shipping-api',
      config: 'oapi-codegen.yaml',
      outputDirectory: 'generated',
      generatedMode: 'committed',
    });
    expect(config(tree)).toEqual({
      package: 'shipping_api_server_go',
      generate: {
        models: true,
        'chi-server': true,
        'strict-server': true,
      },
      output: 'generated/server.gen.go',
    });
  });

  it('selects Chi when requested explicitly', async () => {
    const tree = workspace();
    await serverGenerator(tree, { contract: 'shipping-api', framework: 'chi' });

    expect(config(tree).generate).toEqual({
      models: true,
      'chi-server': true,
      'strict-server': true,
    });
  });

  it('scaffolds Echo v5 with models and a strict wrapper by default', async () => {
    const tree = workspace();
    await serverGenerator(tree, {
      contract: 'shipping-api',
      framework: 'echo5',
    });

    expect(config(tree).generate).toEqual({
      models: true,
      'echo5-server': true,
      'strict-server': true,
    });
  });

  it('scaffolds std-http without a strict wrapper and normalizes project options', async () => {
    const tree = workspace();
    await serverGenerator(tree, {
      contract: 'shipping-api',
      name: 'web-server',
      directory: 'libs\\http server',
      package: '99-Web-Server',
      tags: 'domain:shipping, protocol:openapi, domain:shipping',
      framework: 'std-http',
      strict: false,
      outputDirectory: 'gen\\code',
      generatedMode: 'ephemeral',
    });

    expect(getProjects(tree).get('web-server')).toMatchObject({
      root: 'libs/http server',
      tags: ['domain:shipping', 'protocol:openapi'],
    });
    expect(readJson(tree, 'libs/http server/openapi-go.json')).toMatchObject({
      outputDirectory: 'gen/code',
      generatedMode: 'ephemeral',
    });
    expect(config(tree, 'libs/http server')).toEqual({
      package: 'pkg_99_web_server',
      generate: {
        models: true,
        'std-http-server': true,
        'strict-server': false,
      },
      output: 'gen/code/server.gen.go',
    });
  });

  it('ignores only the configured ephemeral output directory and preserves existing rules', async () => {
    const tree = workspace();
    const ignore = `${root}/.gitignore`;
    tree.write(ignore, '/local.env');
    const options = {
      contract: 'shipping-api',
      outputDirectory: 'nested/generated [Go]',
      generatedMode: 'ephemeral' as const,
    };

    await serverGenerator(tree, options);
    expect(tree.read(ignore, 'utf8')).toBe(
      '/local.env\n/nested/generated \\[Go\\]/\n',
    );
    const changes = tree.listChanges();
    await serverGenerator(tree, options);
    expect(tree.listChanges()).toEqual(changes);
    expect(tree.isFile(`${root}/openapi-go.json`)).toBe(true);
    expect(tree.isFile(`${root}/oapi-codegen.yaml`)).toBe(true);
  });

  it('rejects a missing or unregistered contract without changing the workspace', async () => {
    const tree = workspace();
    addProjectConfiguration(tree, 'app', { root: 'apps/app' });
    const original = tree.listChanges();

    await expect(
      serverGenerator(tree, { contract: 'missing' }),
    ).rejects.toThrow(/Contract "missing".*does not exist/);
    await expect(serverGenerator(tree, { contract: 'app' })).rejects.toThrow(
      /Contract "app".*metadata\.openapi/,
    );
    expect(tree.listChanges()).toEqual(original);
  });

  it('accepts models=false for an independent non-strict server and rejects unsafe combinations', async () => {
    const independent = workspace();
    await serverGenerator(independent, {
      contract: 'shipping-api',
      strict: false,
      models: false,
    });
    expect(config(independent).generate).toEqual({
      'chi-server': true,
      'strict-server': false,
      models: false,
    });

    const strict = workspace();
    const original = strict.listChanges();
    await expect(
      serverGenerator(strict, { contract: 'shipping-api', models: false }),
    ).rejects.toThrow(/Strict Server.*--models=true/);
    expect(strict.listChanges()).toEqual(original);

    const withParameters = workspace();
    const entry = 'contracts/shipping/openapi.yaml';
    const spec = withParameters.read(entry, 'utf-8') ?? '';
    withParameters.write(
      entry,
      spec.replace(
        '      responses:',
        '      parameters: [{ in: query, name: page, schema: { type: integer } }]\n      responses:',
      ),
    );
    const previous = withParameters.listChanges();
    await expect(
      serverGenerator(withParameters, {
        contract: 'shipping-api',
        strict: false,
        models: false,
      }),
    ).rejects.toThrow(/--models=false.*--models=true/);
    expect(withParameters.listChanges()).toEqual(previous);
  });

  it('rejects disabling models for a strict Echo v5 server before writing', async () => {
    const tree = workspace();
    const before = tree.listChanges();

    await expect(
      serverGenerator(tree, {
        contract: 'shipping-api',
        framework: 'echo5',
        models: false,
      }),
    ).rejects.toThrow(/Strict Server.*--models=true/);
    expect(tree.listChanges()).toEqual(before);
  });

  it.each([
    {
      condition: 'parameters',
      beforeResponses:
        '      parameters: [{ in: query, name: page, schema: { type: integer } }]\n',
      response: "'204': { description: OK }",
    },
    {
      condition: 'references',
      beforeResponses: '',
      response: "'204': { $ref: './responses.yaml#/NoContent' }",
    },
  ])(
    'rejects disabling models for a non-strict Echo v5 server with $condition before writing',
    async ({ beforeResponses, response }) => {
      const tree = workspace();
      const entry = 'contracts/shipping/openapi.yaml';
      const spec = tree.read(entry, 'utf8') ?? '';
      tree.write(
        entry,
        spec.replace(
          "      responses:\n        '204': { description: OK }",
          `${beforeResponses}      responses:\n        ${response}`,
        ),
      );
      const before = tree.listChanges();

      await expect(
        serverGenerator(tree, {
          contract: 'shipping-api',
          framework: 'echo5',
          strict: false,
          models: false,
        }),
      ).rejects.toThrow(/--models=false.*--models=true/);
      expect(tree.listChanges()).toEqual(before);
    },
  );

  it('preserves an identical scaffold and reports changes to its native configuration', async () => {
    const tree = workspace();
    const options = { contract: 'shipping-api' };
    await serverGenerator(tree, options);
    tree.write(
      `${root}/generated/server.gen.go`,
      'package shipping_api_server_go\n',
    );
    const expected = tree.listChanges();

    await serverGenerator(tree, options);
    expect(tree.listChanges()).toEqual(expected);

    await expect(
      serverGenerator(tree, { ...options, strict: false }),
    ).rejects.toThrow(/oapi-codegen.yaml.*generate/);
    expect(tree.listChanges()).toEqual(expected);
  });

  it('rejects an output that escapes through a symbolic link before writing any files', async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'openapi-go-server-'));
    const outside = mkdtempSync(join(tmpdir(), 'openapi-go-outside-'));
    try {
      symlinkSync(outside, join(workspaceRoot, 'linked'), 'junction');
      const tree = workspace();
      Object.defineProperty(tree, 'root', { value: workspaceRoot });
      const original = tree.listChanges();

      await expect(
        serverGenerator(tree, {
          contract: 'shipping-api',
          directory: 'linked/server',
        }),
      ).rejects.toThrow(/directory.*outside/);
      expect(tree.listChanges()).toEqual(original);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('keeps generated output separate from other project roots and scaffold files', async () => {
    const tree = workspace();
    await serverGenerator(tree, { contract: 'shipping-api' });
    const original = tree.listChanges();

    await expect(
      serverGenerator(tree, {
        contract: 'shipping-api',
        name: 'another-server',
        directory: 'libs/generated/go/shipping-api-server-go/generated/nested',
      }),
    ).rejects.toThrow(/output .*overlaps/);
    await expect(
      serverGenerator(tree, {
        contract: 'shipping-api',
        name: 'another-server',
        outputDirectory: 'oapi-codegen.yaml/subdir',
      }),
    ).rejects.toThrow(/outputDirectory.*oapi-codegen\.yaml/);
    expect(tree.listChanges()).toEqual(original);
  });

  it('rejects unknown server frameworks and generated modes before changing files', async () => {
    const tree = workspace();
    const original = tree.listChanges();
    await expect(
      serverGenerator(tree, {
        contract: 'shipping-api',
        framework: 'gin' as 'chi',
      }),
    ).rejects.toThrow(/framework.*chi.*std-http.*echo5/);
    await expect(
      serverGenerator(tree, {
        contract: 'shipping-api',
        generatedMode: 'untracked' as 'ephemeral',
      }),
    ).rejects.toThrow(/generatedMode.*committed.*ephemeral/);
    expect(tree.listChanges()).toEqual(original);
  });

  it('rejects overlapping outputs even when the new project root stays outside the existing output', async () => {
    const tree = workspace();
    await serverGenerator(tree, {
      contract: 'shipping-api',
      directory: 'libs/generated',
      outputDirectory: 'nested/generated',
    });
    const original = tree.listChanges();

    await expect(
      serverGenerator(tree, {
        contract: 'shipping-api',
        name: 'another-server',
        directory: 'libs/generated/nested',
        outputDirectory: 'generated/child',
      }),
    ).rejects.toThrow(/output .*overlaps/);
    expect(tree.listChanges()).toEqual(original);
  });
});

it.each(['project.json', 'openapi-go.json', 'oapi-codegen.yaml', '.gitignore'])(
  'rejects an ignored planned Go scaffold file %s before writing',
  async (file) => {
    const tree = workspace();
    tree.write('.nxignore', `/${root}/${file}\n`);
    const before = tree.listChanges();
    await expect(
      serverGenerator(tree, {
        contract: 'shipping-api',
        generatedMode: 'ephemeral',
      }),
    ).rejects.toThrow(/ignored by Nx/);
    expect(tree.listChanges()).toEqual(before);
  },
);

it.each(['!libs/server', 'libs/out (Go)'])(
  'rejects an unsafe Go output under %s before writing',
  async (directory) => {
    const tree = workspace();
    const before = tree.listChanges();
    await expect(
      serverGenerator(tree, { contract: 'shipping-api', directory }),
    ).rejects.toThrow(/cannot be safely cached on Nx 23.2/);
    expect(tree.listChanges()).toEqual(before);
  },
);
