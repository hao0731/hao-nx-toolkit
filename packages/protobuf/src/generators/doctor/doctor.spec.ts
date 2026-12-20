import { addProjectConfiguration, logger } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { mkdtempSync, rmSync } from 'node:fs';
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
    JSON.stringify({ config: 'buf.gen.yaml' }),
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
