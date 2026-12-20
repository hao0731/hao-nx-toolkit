import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import adopt from './adopt';

it('rejects a legacy or multi-module workspace before modifying the project', async () => {
  for (const [source, diagnostic] of [
    ['version: v1\n', /Buf v2/],
    [
      'version: v2\nmodules:\n  - path: proto\n  - path: legacy\n',
      /one module/,
    ],
  ] as const) {
    const tree = createTreeWithEmptyWorkspace();
    tree.write('specs/buf.yaml', source);
    const changes = tree.listChanges();
    await expect(
      adopt(tree, { name: 'specs', directory: 'specs' }),
    ).rejects.toThrow(diagnostic);
    expect(tree.listChanges()).toEqual(changes);
  }
});
