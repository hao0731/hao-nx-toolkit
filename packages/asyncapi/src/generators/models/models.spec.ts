import { writeJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { expect, it } from 'vitest';
import models from './models';

it.each([
  { outputs: [] },
  { dependsOn: [] },
  { options: { arbitrary: true } },
  { continuous: true, cache: false },
])(
  'rejects defaults that break the generated target before writing (%j)',
  async (override) => {
    const tree = createTreeWithEmptyWorkspace();
    writeJson(tree, 'nx.json', {
      plugins: ['@hao-nx-toolkit/asyncapi'],
      targetDefaults: {
        '@hao-nx-toolkit/asyncapi:codegen': [
          { filter: { projects: ['tag:role:production'] }, ...override },
        ],
      },
    });
    writeJson(tree, 'events/project.json', {
      name: 'events',
      metadata: { asyncapi: { entry: 'asyncapi.yaml' } },
    });
    const before = tree.listChanges();
    await expect(
      models(tree, {
        name: 'event-models',
        contract: 'events',
        language: 'go',
        package: 'events',
      }),
    ).rejects.toThrow(/must retain the AsyncAPI codegen executor/);
    expect(tree.listChanges()).toEqual(before);
  },
);
