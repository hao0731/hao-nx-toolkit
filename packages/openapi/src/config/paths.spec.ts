import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  normalizeRelativePath,
  resolveBundleOutput,
  resolveWorkspacePath,
} from './paths';

describe('relative OpenAPI paths', () => {
  it('preserves spaces and normalizes Windows separators', () => {
    expect(normalizeRelativePath('shared specs\\openapi.yaml', 'entry')).toBe(
      'shared specs/openapi.yaml',
    );
  });

  it.each([
    '',
    ' ',
    '.',
    '../outside.yaml',
    'nested/../../outside.yaml',
    'C:relative.yaml',
    'C:\\outside.yaml',
    '\\\\server\\share',
    '/outside.yaml',
  ])('rejects unsafe entry %j', (entry) => {
    expect(() => normalizeRelativePath(entry, 'entry')).toThrow(
      /entry.*relative path/,
    );
  });
});

describe('paths in an OpenAPI workspace', () => {
  const directories: string[] = [];

  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects a new bundle under a symbolic link outside the workspace', () => {
    const temporary = mkdtempSync(join(tmpdir(), 'openapi-paths-'));
    directories.push(temporary);
    const workspace = join(temporary, 'workspace');
    const outside = join(temporary, 'outside');
    mkdirSync(workspace);
    mkdirSync(outside);
    symlinkSync(outside, join(workspace, 'dist'), 'junction');

    expect(() =>
      resolveWorkspacePath(workspace, 'dist/shipping/openapi.yaml', 'bundle'),
    ).toThrow(/bundle.*outside/);
  });
});

describe('bundle outputs', () => {
  it('assigns each scoped and unscoped project a distinct portable output', () => {
    const outputs = [
      'shipping',
      '@scope/shipping',
      '@scope-shipping',
      'Shipping',
      'CON',
    ].map((name) => resolveBundleOutput(name, 'outputs\\API bundles'));

    expect(outputs[0]).toBe('outputs/API bundles/shipping/openapi.yaml');
    expect(
      outputs.every((output) =>
        /^outputs\/API bundles\/[^/]+\/openapi\.yaml$/.test(output),
      ),
    ).toBe(true);
    expect(new Set(outputs.map((output) => output.toLowerCase())).size).toBe(
      outputs.length,
    );
    expect(outputs[4]).not.toMatch(/\/CON\//i);
  });
});
