import { describe, expect, it } from 'vitest';
import { createNodesV2 } from './index';

describe('openapi-go', () => {
  it('does not infer a project without matching configuration', async () => {
    const [, inferProjects] = createNodesV2;
    await expect(
      Promise.resolve(
        inferProjects([], undefined, {
          workspaceRoot: process.cwd(),
          nxJsonConfiguration: {},
        }),
      ),
    ).resolves.toEqual([]);
  });
});
