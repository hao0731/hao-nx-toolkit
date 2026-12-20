import { addProjectConfiguration, getProjects, readJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import modelsGenerator from './models';

describe('OpenAPI Go models generator', () => {
  it('scaffolds models with unused schemas retained and no client or server generation', async () => {
    const tree = createTreeWithEmptyWorkspace();
    addProjectConfiguration(tree, 'auth-api', {
      root: 'contracts/auth',
      projectType: 'library',
      metadata: { openapi: { entry: 'openapi.yaml' } },
    });

    const options = {
      contract: 'auth-api',
      name: 'auth-models',
      directory: 'libs/auth models',
      package: 'Auth-Models',
      outputDirectory: 'codegen/types',
      generatedMode: 'ephemeral' as const,
      tags: 'domain:auth',
    };
    await modelsGenerator(tree, options);

    const root = 'libs/auth models';
    expect(getProjects(tree).get('auth-models')).toMatchObject({
      root,
      projectType: 'library',
      tags: ['type:generated', 'protocol:openapi', 'domain:auth'],
    });
    expect(readJson(tree, `${root}/openapi-go.json`)).toEqual({
      contract: 'auth-api',
      config: 'oapi-codegen.yaml',
      outputDirectory: 'codegen/types',
      generatedMode: 'ephemeral',
    });
    expect(
      parse(tree.read(`${root}/oapi-codegen.yaml`, 'utf-8') ?? ''),
    ).toEqual({
      package: 'auth_models',
      generate: { models: true },
      'output-options': { 'skip-prune': true },
      output: 'codegen/types/models.gen.go',
    });

    const previous = tree.listChanges();
    await modelsGenerator(tree, options);
    expect(tree.listChanges()).toEqual(previous);
  });
});
