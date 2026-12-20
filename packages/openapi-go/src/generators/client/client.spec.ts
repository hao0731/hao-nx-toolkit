import { addProjectConfiguration, getProjects, readJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import serverGenerator from '../server/server';
import clientGenerator from './client';

describe('OpenAPI Go client generator', () => {
  it('scaffolds an HTTP client with its own package and output for the same contract as the server', async () => {
    const tree = createTreeWithEmptyWorkspace();
    addProjectConfiguration(tree, 'auth-api', {
      root: 'contracts/auth',
      projectType: 'library',
      metadata: { openapi: { entry: 'openapi.yaml' } },
    });
    await serverGenerator(tree, { contract: 'auth-api' });

    const options = { contract: 'auth-api' };
    await clientGenerator(tree, options);

    const root = 'libs/generated/go/auth-api-client-go';
    expect(getProjects(tree).get('auth-api-client-go')).toMatchObject({
      root,
      projectType: 'library',
    });
    expect(readJson(tree, `${root}/openapi-go.json`)).toEqual({
      contract: 'auth-api',
      config: 'oapi-codegen.yaml',
      outputDirectory: 'generated',
      generatedMode: 'committed',
    });
    expect(
      parse(tree.read(`${root}/oapi-codegen.yaml`, 'utf-8') ?? ''),
    ).toEqual({
      package: 'auth_api_client_go',
      generate: { models: true, client: true },
      output: 'generated/client.gen.go',
    });
    expect(
      parse(
        tree.read(
          'libs/generated/go/auth-api-server-go/oapi-codegen.yaml',
          'utf-8',
        ) ?? '',
      ),
    ).toMatchObject({
      package: 'auth_api_server_go',
      output: 'generated/server.gen.go',
    });

    const previous = tree.listChanges();
    await clientGenerator(tree, options);
    expect(tree.listChanges()).toEqual(previous);
  });
});
