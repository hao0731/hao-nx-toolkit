import {
  readProjectConfiguration,
  readJson,
  readNxJson,
  updateNxJson,
} from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import init from './init';

const plugin = '@hao-nx-toolkit/asyncapi';

describe('AsyncAPI init', () => {
  it('declares pinned validation tools without scheduling installation when skipped', async () => {
    const tree = createTreeWithEmptyWorkspace();
    const result = await init(tree, { skipFormat: true, skipInstall: true });

    expect(result).toBeUndefined();
    expect(readJson(tree, 'package.json').devDependencies).toMatchObject({
      '@asyncapi/parser': '3.6.6',
      '@asyncapi/bundler': '1.1.1',
      '@stoplight/spectral-cli': '6.17.1',
    });
    expect(readJson(tree, 'package.json').devDependencies).not.toHaveProperty(
      '@asyncapi/modelina',
    );
  });

  it('enables governance after initialization and preserves the resulting project on rerun', async () => {
    const tree = createTreeWithEmptyWorkspace();
    await init(tree, { skipFormat: true, skipInstall: true });
    const options = { governance: true, skipInstall: true, skipFormat: true };
    await init(tree, options);
    const before = tree.listChanges();
    expect(readProjectConfiguration(tree, 'asyncapi-governance')).toMatchObject(
      {
        root: 'asyncapi-governance',
        metadata: { asyncapiGovernance: true },
      },
    );
    await init(tree, options);
    expect(tree.listChanges()).toEqual(before);
  });

  it('registers the plugin once while preserving existing plugin configuration', async () => {
    const tree = createTreeWithEmptyWorkspace();
    const existing = { plugin: '@nx/js/typescript', include: ['packages/**'] };
    updateNxJson(tree, { plugins: [existing] });

    await init(tree, { skipFormat: true });
    expect(readNxJson(tree)?.plugins).toEqual([existing, { plugin }]);

    await init(tree, { skipFormat: true });
    expect(readNxJson(tree)?.plugins).toEqual([existing, { plugin }]);
  });
});
