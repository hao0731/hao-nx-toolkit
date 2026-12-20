import { readNxJson, updateNxJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import init from './init';

const plugin = '@hao-nx-toolkit/asyncapi';

describe('AsyncAPI init', () => {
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
