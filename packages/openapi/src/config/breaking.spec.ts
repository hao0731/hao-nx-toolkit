import { describe, expect, it } from 'vitest';
import { resolveBreakingOptions } from './breaking';

describe('OpenAPI breaking options', () => {
  it('takes the baseline artifact from the CLI and merges other settings by precedence', () => {
    const resolved = resolveBreakingOptions(
      { baselineFile: 'artifacts\\API v1.yaml', format: 'json' },
      { against: 'release/2', failOn: 'warning' },
      { against: 'origin/main', reportFile: 'reports/result.json' },
    );

    expect(resolved).toEqual({
      baselineFile: 'artifacts/API v1.yaml',
      policy: { mode: 'enforce', source: 'current' },
      format: 'json',
      failOn: 'warning',
      reportFile: 'reports/result.json',
      onMissingBaseline: 'fail',
      renames: {},
    });
  });
});
it.each(['CLI', 'project', 'workspace'] as const)(
  'rejects baseline conflicts in the %s options',
  (layer) => {
    const inputs = ['CLI', 'project', 'workspace'].map((name) =>
      name === layer ? { against: 'main', baselineFile: 'previous.yaml' } : {},
    );
    expect(() => resolveBreakingOptions(...inputs)).toThrow(
      new RegExp(`${layer}.*against.*baselineFile`),
    );
  },
);
it.each([
  { shipping: 'current', 'older-shipping': 'current' },
  { shipping: 'shipping' },
])(
  'rejects renames without distinct source and destination names: %j',
  (renames) => {
    expect(() =>
      resolveBreakingOptions(undefined, undefined, { renames }),
    ).toThrow(/workspace.*renames.*one-to-one/);
  },
);
