import { addProjectConfiguration, logger } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import doctor from './doctor';

it('diagnoses missing workspace Buf without demanding language tools', () => {
  const root = mkdtempSync(join(tmpdir(), 'protobuf-doctor-'));
  const tree = createTreeWithEmptyWorkspace();
  Object.defineProperty(tree, 'root', { value: root });
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  try {
    const before = tree.listChanges();
    doctor(tree);
    expect(warn.mock.calls.flat().join(' ')).toContain('Buf 1.76.0');
    expect(warn.mock.calls.flat().join(' ')).toContain('protobuf:init');
    expect(
      [...warn.mock.calls, ...info.mock.calls].flat().join(' '),
    ).not.toMatch(/javac|protoc-gen-go/);
    expect(tree.listChanges()).toEqual(before);
  } finally {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});

it('reports configured Java tools missing while leaving Go tools unchecked', () => {
  const root = mkdtempSync(join(tmpdir(), 'protobuf-doctor-'));
  const tree = createTreeWithEmptyWorkspace();
  Object.defineProperty(tree, 'root', { value: root });
  addProjectConfiguration(tree, 'java-stubs', { root: 'java-stubs' });
  tree.write(
    'java-stubs/protobuf.codegen.json',
    JSON.stringify({
      contract: 'api',
      config: 'buf.gen.yaml',
      outputDirectory: 'generated',
      generatedMode: 'committed',
    }),
  );
  tree.write(
    'java-stubs/buf.gen.yaml',
    [
      'version: v2',
      'plugins:',
      '  - protoc_builtin: java',
      '    out: generated/messages',
      '  - local: protoc-gen-grpc-java',
      '    out: generated/grpc',
    ].join('\n'),
  );
  vi.stubEnv('PATH', root);
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  try {
    doctor(tree);
    const diagnostics = warn.mock.calls.flat().join(' ');
    expect(diagnostics).toContain('protoc-gen-grpc-java');
    expect(diagnostics).toContain('missing from PATH');
    expect(diagnostics).toContain('javac');
    expect(diagnostics).not.toContain('protoc-gen-go');
    expect(info.mock.calls.flat().join(' ')).toContain('java-stubs');
  } finally {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});

it('reports required locks and unmanaged output without changing the tree', () => {
  const root = mkdtempSync(join(tmpdir(), 'protobuf-doctor-'));
  const tree = createTreeWithEmptyWorkspace();
  Object.defineProperty(tree, 'root', { value: root });
  addProjectConfiguration(tree, 'api', {
    root: 'api',
    metadata: { protobuf: { config: 'buf.yaml' } },
  });
  tree.write(
    'api/buf.yaml',
    'version: v2\ndeps: [buf.build/googleapis/googleapis]\n',
  );
  addProjectConfiguration(tree, 'stubs', { root: 'stubs' });
  tree.write(
    'stubs/protobuf.codegen.json',
    JSON.stringify({
      contract: 'api',
      config: 'buf.gen.yaml',
      outputDirectory: 'generated',
      generatedMode: 'committed',
    }),
  );
  tree.write(
    'stubs/buf.gen.yaml',
    'version: v2\nplugins: [{local: protoc-gen-go, out: generated}]\n',
  );
  mkdirSync(join(root, 'stubs/generated'), { recursive: true });
  writeFileSync(join(root, 'stubs/generated/manual.go'), 'package manual');
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  try {
    const before = tree.listChanges();
    doctor(tree);
    const diagnostics = warn.mock.calls.flat().join(' ');
    expect(diagnostics).toContain('Missing api/buf.lock');
    expect(diagnostics).toContain('manual.go');
    expect(tree.listChanges()).toEqual(before);
  } finally {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});

it('reports the native working directory and leaves custom commands unverified', () => {
  const tree = createTreeWithEmptyWorkspace();
  const root = mkdtempSync(join(tmpdir(), 'protobuf-doctor-native-'));
  Object.defineProperty(tree, 'root', { value: root });
  mkdirSync(join(root, 'tool chain'));
  addProjectConfiguration(tree, 'stubs', { root: 'stubs' });
  tree.write(
    'stubs/protobuf.codegen.json',
    JSON.stringify({
      contract: 'api',
      config: 'buf.gen.yaml',
      outputDirectory: 'generated',
      generatedMode: 'committed',
      workingDirectory: 'tool chain',
    }),
  );
  tree.write(
    'stubs/buf.gen.yaml',
    'version: v2\nplugins: [{local: [go, tool, protoc-gen-go], out: generated}]\n',
  );
  const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.stubEnv('PATH', root);
  try {
    const before = tree.listChanges();
    doctor(tree);
    const diagnostics = [...info.mock.calls, ...warn.mock.calls]
      .flat()
      .join(' ');
    expect(diagnostics).toContain('runtime local');
    expect(diagnostics).toContain('working directory "tool chain"');
    expect(diagnostics).toContain('go: custom tool not verified');
    expect(diagnostics).toContain('cache disabled');
    expect(tree.listChanges()).toEqual(before);
  } finally {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});

it('reports self-contained Docker generation without checking container tools on the host', () => {
  const tree = createTreeWithEmptyWorkspace();
  addProjectConfiguration(tree, 'stubs', { root: 'stubs' });
  tree.write(
    'stubs/protobuf.codegen.json',
    JSON.stringify({
      contract: 'api',
      config: 'buf.gen.yaml',
      outputDirectory: 'generated',
      generatedMode: 'committed',
      runtime: { type: 'docker', image: 'toolchain:1' },
    }),
  );
  tree.write(
    'stubs/buf.gen.yaml',
    'version: v2\nplugins: [{local: protoc-gen-go, out: generated}]\n',
  );
  const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  try {
    doctor(tree);
    expect(info.mock.calls.flat().join(' ')).toContain('runtime docker');
    expect(info.mock.calls.flat().join(' ')).toContain('toolchain:1');
    expect(
      [...info.mock.calls, ...warn.mock.calls].some(([message]) =>
        String(message).startsWith('protoc-gen-go:'),
      ),
    ).toBe(false);
  } finally {
    vi.restoreAllMocks();
  }
});
