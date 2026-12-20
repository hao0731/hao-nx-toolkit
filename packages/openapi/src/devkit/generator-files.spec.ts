import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { assertGeneratorFilesVisible } from './index';

vi.mock('node:os', async (load) => ({
  ...(await load<typeof import('node:os')>()),
  homedir: vi.fn(),
}));

it('uses the explicitly configured global Git excludes file', () => {
  const root = mkdtempSync(join(tmpdir(), 'openapi-ignore-'));
  try {
    vi.mocked(homedir).mockReturnValue(root);
    const tree = createTreeWithEmptyWorkspace();
    tree.root = root;
    const gitConfig = join(root, 'git');
    mkdirSync(gitConfig);
    const excludes = join(root, 'custom ignores');
    writeFileSync(
      join(gitConfig, 'config'),
      `[core]\n  excludesFile = "${excludes}"\n`,
    );
    writeFileSync(join(gitConfig, 'ignore'), '/generated-config.yaml\n');
    writeFileSync(excludes, '/ignored-config.yaml\n');
    vi.stubEnv('XDG_CONFIG_HOME', root);

    expect(() =>
      assertGeneratorFilesVisible(tree, ['ignored-config.yaml']),
    ).toThrow(/ignored-config.yaml.*ignored by Nx/);
    expect(() =>
      assertGeneratorFilesVisible(tree, ['generated-config.yaml']),
    ).not.toThrow();
  } finally {
    vi.mocked(homedir).mockReset();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
