import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveOapiCodegen } from './index';

vi.mock('node:child_process', () => ({
  execFileSync: (_command: string, args: string[]) => {
    if (args[0] === 'version') return 'go version go1.26.2 darwin/arm64\n';
    if (args[0] === 'mod') {
      return JSON.stringify({
        Require: [
          {
            Path: 'github.com/oapi-codegen/oapi-codegen/v2',
            Version: 'v2.9.0',
          },
        ],
        Replace: null,
        Tool: [
          { Path: 'github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen' },
        ],
      });
    }
    return 'github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen\nv2.9.0\n';
  },
}));

describe('oapi-codegen tool resolution', () => {
  it('selects the tool declared in a Go module that has a checked-in dependency lock', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'openapi-go-tool '));
    try {
      const go = join(cwd, process.platform === 'win32' ? 'go.exe' : 'go');
      writeFileSync(go, 'fixture executable', { mode: 0o755 });
      const moduleDirectory = 'build tool';
      const moduleRoot = join(cwd, moduleDirectory);
      mkdirSync(moduleRoot);
      writeFileSync(
        join(moduleRoot, 'go.mod'),
        `module example.com/tool

go 1.26.2

tool github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen

require github.com/oapi-codegen/oapi-codegen/v2 v2.9.0
`,
      );
      writeFileSync(
        join(moduleRoot, 'go.sum'),
        'github.com/oapi-codegen/oapi-codegen/v2 v2.9.0 h1:fixture\n',
      );
      const options = { cwd, goTool: { moduleDirectory }, env: { PATH: cwd } };
      const tool = resolveOapiCodegen(options);
      expect(tool).toMatchObject({
        command: realpathSync(go),
        args: [
          'tool',
          'github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen',
        ],
        cwd: moduleRoot,
        source: 'go-tool',
        version: '2.9.0',
        env: { GOWORK: 'off', GOFLAGS: '-mod=readonly' },
      });
      expect(resolveOapiCodegen(options).identity).toBe(tool.identity);
      writeFileSync(join(moduleRoot, 'go.sum'), 'changed checksums\n');
      expect(resolveOapiCodegen(options).identity).not.toBe(tool.identity);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('selects oapi-codegen from PATH when a binary path is omitted', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'openapi-go-path '));
    try {
      const filename =
        process.platform === 'win32' ? 'oapi-codegen.exe' : 'oapi-codegen';
      const binary = join(cwd, filename);
      writeFileSync(binary, 'fixture executable', { mode: 0o755 });

      expect(resolveOapiCodegen({ cwd, env: { PATH: cwd } })).toMatchObject({
        command: realpathSync(binary),
        source: 'path',
        version: '2.9.0',
      });
      const firstIdentity = resolveOapiCodegen({
        cwd,
        env: { PATH: cwd },
      }).identity;
      writeFileSync(binary, 'fixture executable replaced on the same path');
      expect(resolveOapiCodegen({ cwd, env: { PATH: cwd } }).identity).not.toBe(
        firstIdentity,
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('uses the explicitly selected executable and reads the native version output', () => {
    expect(
      resolveOapiCodegen({ cwd: process.cwd(), binary: process.execPath }),
    ).toMatchObject({
      command: realpathSync(process.execPath),
      args: [],
      source: 'binary',
      version: '2.9.0',
      identity: expect.stringMatching(/^[\da-f]{64}$/),
    });
  });
});
