import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { compareOpenApi, getOasdiffVersion } from './index';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));
const spawn = vi.mocked(spawnSync);
const options = {
  cwd: process.cwd(),
  baseline: 'older spec.yaml',
  revision: 'new spec.yaml',
  binary: 'custom-oasdiff',
};

// Captured from oasdiff 1.46.0 for a new required request property.
const requiredProperty = {
  id: 'request-property-became-required',
  text: 'the request property `serviceAccountName` became required',
  level: 3,
  operation: 'POST',
  operationId: 'exchange',
  path: '/tokens/exchange',
};

function completed(status: number, stdout: string, stderr = '') {
  spawn.mockReturnValue({
    pid: 1,
    status,
    signal: null,
    stdout,
    stderr,
    output: [null, stdout, stderr],
  });
}

beforeEach(() => spawn.mockReset());

describe('compareOpenApi', () => {
  it('reports a newly required field as breaking from old to new', () => {
    completed(1, JSON.stringify([requiredProperty]));

    expect(compareOpenApi(options)).toMatchObject({
      status: 'breaking',
      changes: [requiredProperty],
    });
    const [binary, args] = spawn.mock.calls[0];
    expect(binary).toBe('custom-oasdiff');
    expect(args?.slice(0, 3)).toEqual([
      'breaking',
      resolve(options.cwd, options.baseline),
      resolve(options.cwd, options.revision),
    ]);
  });

  it('applies the selected severity threshold and keeps the warning in both reports', () => {
    const warning = {
      id: 'request-property-pattern-changed',
      text: 'changed the pattern of the request property `token` from `a+` to `a*b`',
      level: 2,
      operation: 'POST',
      operationId: 'exchange',
      path: '/tokens/exchange',
    };
    completed(0, JSON.stringify([warning]));
    expect(compareOpenApi(options)).toMatchObject({
      status: 'pass',
      changes: [warning],
    });
    expect(spawn.mock.calls[0][1]).toContain('--fail-on=ERR');

    completed(1, JSON.stringify([warning]));
    expect(compareOpenApi({ ...options, failOn: 'warning' })).toMatchObject({
      status: 'breaking',
      changes: [warning],
    });
    expect(spawn.mock.calls[1][1]).toContain('--fail-on=WARN');
  });

  it('reports a tool failure separately from an API breaking change', () => {
    completed(
      102,
      '',
      'Error: failed to load base spec from "older spec.yaml"',
    );

    expect(() => compareOpenApi(options)).toThrow(
      /oasdiff failed \(exit 102\).*failed to load base spec/,
    );
  });

  it.each(['not JSON', '{}', '[{"level":2}]'])(
    'rejects invalid reports even when the tool exits successfully (%s)',
    (payload) => {
      completed(0, payload);

      expect(() => compareOpenApi(options)).toThrow(
        /oasdiff returned invalid JSON/,
      );
    },
  );

  it('rejects exit codes that disagree with the reported findings', () => {
    completed(0, JSON.stringify([requiredProperty]));
    expect(() => compareOpenApi(options)).toThrow(/exit 0 disagrees/);

    completed(1, '[]');
    expect(() => compareOpenApi(options)).toThrow(/exit 1 disagrees/);
  });

  it('gives an installation hint when oasdiff is missing', () => {
    spawn.mockReturnValue({
      pid: 0,
      status: null,
      signal: null,
      stdout: '',
      stderr: '',
      output: [],
      error: Object.assign(new Error('spawn oasdiff ENOENT'), {
        code: 'ENOENT',
      }),
    });

    expect(() => compareOpenApi({ ...options, binary: undefined })).toThrow(
      /Install oasdiff 1\.46\.0.*PATH.*oasdiffBinary/,
    );
    expect(spawn.mock.calls[0][0]).toBe('oasdiff');
  });

  it('uses bundled defaults and disallows external references, fetching and uploads', () => {
    completed(0, '[]');

    expect(compareOpenApi(options)).toEqual({
      status: 'pass',
      changes: [],
      stderr: '',
    });
    const args = spawn.mock.calls[0][1];
    expect(args).toEqual(
      expect.arrayContaining([
        '--allow-external-refs=false',
        '--fetch=false',
        '--open=false',
      ]),
    );
    const config = args?.find((argument) => argument.startsWith('--config='));
    if (!config) throw new Error('Missing oasdiff config argument.');
    expect(
      JSON.parse(readFileSync(config.slice('--config='.length), 'utf8')),
    ).toEqual({});
  });
});

describe('getOasdiffVersion', () => {
  it('reports the configured executable version', () => {
    completed(0, 'oasdiff version 1.46.0\n');

    expect(getOasdiffVersion(options)).toBe('1.46.0');
  });
});
