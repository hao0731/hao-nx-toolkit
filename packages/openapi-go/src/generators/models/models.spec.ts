import { addProjectConfiguration, getProjects, readJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import modelsGenerator from './models';

describe('OpenAPI Go models generator', () => {
  it('scaffolds models with unused schemas retained and no client or server generation', async () => {
    const tree = createTreeWithEmptyWorkspace();
    addProjectConfiguration(tree, 'shipping-api', {
      root: 'contracts/shipping',
      projectType: 'library',
      metadata: { openapi: { entry: 'openapi.yaml' } },
    });

    const options = {
      contract: 'shipping-api',
      name: 'shipping-models',
      directory: 'libs/shipping models',
      package: 'Shipping-Models',
      outputDirectory: 'codegen/types',
      generatedMode: 'ephemeral' as const,
      tags: 'domain:shipping',
    };
    await modelsGenerator(tree, options);

    const root = 'libs/shipping models';
    expect(getProjects(tree).get('shipping-models')).toMatchObject({
      root,
      projectType: 'library',
      tags: ['type:generated', 'protocol:openapi', 'domain:shipping'],
    });
    expect(readJson(tree, `${root}/openapi-go.json`)).toEqual({
      contract: 'shipping-api',
      config: 'oapi-codegen.yaml',
      outputDirectory: 'codegen/types',
      generatedMode: 'ephemeral',
    });
    expect(
      parse(tree.read(`${root}/oapi-codegen.yaml`, 'utf-8') ?? ''),
    ).toEqual({
      package: 'shipping_models',
      generate: { models: true },
      'output-options': { 'skip-prune': true },
      output: 'codegen/types/models.gen.go',
    });

    const previous = tree.listChanges();
    await modelsGenerator(tree, options);
    expect(tree.listChanges()).toEqual(previous);
  });
});
