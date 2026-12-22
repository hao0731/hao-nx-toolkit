import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { readJson, writeJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { afterEach, describe, expect, it } from 'vitest';
import initGenerator from './init';

const workspaces: string[] = [];

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'openapi-go-init-'));
  workspaces.push(root);
  const tree = createTreeWithEmptyWorkspace({ formatter: 'prettier' });
  Object.defineProperty(tree, 'root', { value: root });
  return tree;
}

afterEach(() => {
  for (const root of workspaces.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function installCore(root: string, version: string) {
  const packageRoot = join(root, 'node_modules', '@hao-nx-toolkit', 'openapi');
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ version }));
}

describe('OpenAPI Go init', () => {
  it('registers the adapter once while preserving Core settings and package dependencies', async () => {
    const tree = workspace();
    const localCore = createRequire(__filename).resolve(
      '@hao-nx-toolkit/openapi/package.json',
    );
    const scope = join(tree.root, 'node_modules', '@hao-nx-toolkit');
    mkdirSync(scope, { recursive: true });
    symlinkSync(dirname(localCore), join(scope, 'openapi'), 'junction');
    const core = {
      plugin: '@hao-nx-toolkit/openapi',
      options: { bundleTargetName: 'spec-bundle' },
    };
    writeJson(tree, 'nx.json', { plugins: [core] });
    const manifest = tree.read('package.json', 'utf-8');

    await initGenerator(tree, { skipFormat: true });
    const changes = tree.listChanges();
    await initGenerator(tree, { skipFormat: true });

    expect(readJson(tree, 'nx.json').plugins).toEqual([
      core,
      { plugin: '@hao-nx-toolkit/openapi-go' },
    ]);
    expect(tree.listChanges()).toEqual(changes);
    expect(tree.read('package.json', 'utf-8')).toBe(manifest);
  });

  it('rejects an incompatible Core version before writing settings', async () => {
    const tree = workspace();
    const { version } = createRequire(__filename)('../../../package.json');
    installCore(tree.root, '0.2.0');
    const original = tree.listChanges();
    await expect(initGenerator(tree)).rejects.toThrow(
      `Core 0.2.0 and requires ^${version}`,
    );
    expect(tree.listChanges()).toEqual(original);
  });

  it('reports how to install missing Core and leaves the workspace untouched', async () => {
    const tree = workspace();
    const original = tree.listChanges();
    await expect(initGenerator(tree)).rejects.toThrow(
      /pnpm nx add @hao-nx-toolkit\/openapi/,
    );
    expect(tree.listChanges()).toEqual(original);
  });
});

it('rejects registration when nx.json is ignored', async () => {
  const tree = workspace();
  const localCore = createRequire(__filename).resolve(
    '@hao-nx-toolkit/openapi/package.json',
  );
  const scope = join(tree.root, 'node_modules', '@hao-nx-toolkit');
  mkdirSync(scope, { recursive: true });
  symlinkSync(dirname(localCore), join(scope, 'openapi'), 'junction');
  writeJson(tree, 'nx.json', { plugins: ['@hao-nx-toolkit/openapi'] });
  tree.write('.nxignore', '/nx.json\n');
  const before = tree.listChanges();

  await expect(initGenerator(tree, { skipFormat: true })).rejects.toThrow(
    /nx.json.*ignored by Nx/,
  );
  expect(tree.listChanges()).toEqual(before);
});
