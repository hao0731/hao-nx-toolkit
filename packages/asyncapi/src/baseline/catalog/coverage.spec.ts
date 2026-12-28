import { workspaceRoot } from '@nx/devkit';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const checker = join(workspaceRoot, 'tools/asyncapi-coverage/check.mjs');

it('reports an uncovered specification field and an exclusion without a reason', () => {
  const result = spawnSync(process.execPath, [checker, '-'], {
    input: [
      '| Object | Fields | Coverage | Rule or reason |',
      '| --- | --- | --- | --- |',
      '| AsyncAPI | `id` | Excluded | |',
    ].join('\n'),
    encoding: 'utf8',
  });

  expect(result.stderr).toContain('Uncovered field: AsyncAPI.asyncapi');
  expect(result.stderr).toContain('Missing reason: AsyncAPI.id');
  expect(result.status).toBe(1);
});

it('accounts for the published AsyncAPI 3.0.0 field inventory', () => {
  const result = spawnSync(process.execPath, [checker], { encoding: 'utf8' });

  expect(result.stderr).toBe('');
  expect(result.stdout).toMatch(
    /^AsyncAPI 3\.0\.0: \d+ fields accounted for\./,
  );
  expect(result.status).toBe(0);
});
