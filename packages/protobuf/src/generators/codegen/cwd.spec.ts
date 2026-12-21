import { addProjectConfiguration } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import codegen from './codegen';

it('refuses to create an output containing another generated project’s working directory', () => {
  const tree = createTreeWithEmptyWorkspace();
  addProjectConfiguration(tree, 'api', {
    root: 'contracts/api',
    metadata: { protobuf: { config: 'buf.yaml' } },
  });
  codegen(tree, { name: 'first', contract: 'api', preset: 'go-grpc' });
  const manifest = 'libs/generated/protobuf/first/protobuf.codegen.json';
  const first = JSON.parse(tree.read(manifest, 'utf8') ?? '');
  tree.write(
    manifest,
    JSON.stringify({
      ...first,
      workingDirectory: 'libs/generated/protobuf/second/generated/tools',
    }),
  );
  const before = tree.listChanges();
  expect(() =>
    codegen(tree, { name: 'second', contract: 'api', preset: 'go-grpc' }),
  ).toThrow(/workingDirectory.*second\/generated/);
  expect(tree.listChanges()).toEqual(before);
});

it.each([
  ['@hao-nx-toolkit/asyncapi:codegen', 'other/generated/**/*'],
  ['@hao-nx-toolkit/openapi-go:codegen', 'other/generated/**/*'],
])(
  'protects %s output while permitting a workspace-root working directory',
  (executor, output) => {
    const tree = createTreeWithEmptyWorkspace();
    addProjectConfiguration(tree, 'api', {
      root: 'contracts/api',
      metadata: { protobuf: { config: 'buf.yaml' } },
    });
    addProjectConfiguration(tree, 'other', {
      root: 'other',
      targets: {
        codegen: { executor, outputs: ['{workspaceRoot}/' + output] },
      },
    });
    tree.write('other/generated/tool', 'temporary');
    tree.write('root.txt', 'workspace marker');
    const before = tree.listChanges();
    expect(() =>
      codegen(tree, {
        name: 'generated',
        contract: 'api',
        preset: 'go-grpc',
        workingDirectory: 'other/generated',
      }),
    ).toThrow(/workingDirectory.*other\/generated/);
    expect(tree.listChanges()).toEqual(before);
    codegen(tree, {
      name: 'generated',
      contract: 'api',
      preset: 'go-grpc',
      workingDirectory: '.',
    });
    expect(
      tree.exists('libs/generated/protobuf/generated/protobuf.codegen.json'),
    ).toBe(true);
  },
);

it('rejects a working directory aliased by a symbolic link before scaffolding', () => {
  const directory = mkdtempSync(join(tmpdir(), 'protobuf-cwd-'));
  try {
    const tree = createTreeWithEmptyWorkspace();
    Object.defineProperty(tree, 'root', { value: directory });
    addProjectConfiguration(tree, 'api', {
      root: 'contracts/api',
      metadata: { protobuf: { config: 'buf.yaml' } },
    });
    mkdirSync(join(directory, 'tools'));
    symlinkSync(join(directory, 'tools'), join(directory, 'alias'), 'junction');
    const before = tree.listChanges();
    expect(() =>
      codegen(tree, {
        name: 'generated',
        contract: 'api',
        preset: 'go-grpc',
        workingDirectory: 'alias',
      }),
    ).toThrow(/symbolic link.*alias/);
    expect(tree.listChanges()).toEqual(before);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
