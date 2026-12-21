import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveAsyncApiTool } from './resolve';

it('reports the missing workspace-local tool and required version', () => {
  const root = mkdtempSync(join(tmpdir(), 'asyncapi-tool-'));
  try {
    expect(() => resolveAsyncApiTool(root, '@asyncapi/parser')).toThrow(
      /@asyncapi\/parser.*3\.6\.6.*init/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
