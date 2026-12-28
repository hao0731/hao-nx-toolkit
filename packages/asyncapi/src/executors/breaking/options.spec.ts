import { expect, it } from 'vitest';
import { resolveBreakingOptions } from './options';

it('lets the CLI pin the policy source above project and workspace selectors', () => {
  const workspace = { value: { policy: { source: 'baseline' } } };
  const project = { value: { policy: { source: 'current', mode: 'warn' } } };
  expect(resolveBreakingOptions({}, workspace).policy.source).toBe('baseline');
  expect(resolveBreakingOptions({}, workspace, project).policy).toEqual({
    source: 'current',
    mode: 'warn',
    unclassified: 'warn',
  });
  expect(
    resolveBreakingOptions(
      { policy: { source: 'baseline' } },
      workspace,
      project,
    ).policy.source,
  ).toBe('baseline');
});

it.each([{ mode: 'warn' }, { unclassified: 'warn' }] as const)(
  'rejects explicit policy fields in baseline mode (%j)',
  (policy) => {
    expect(() =>
      resolveBreakingOptions({ policy: { source: 'baseline', ...policy } }),
    ).toThrow('Do not set policy.mode or policy.unclassified explicitly');
  },
);

it('validates the policy selector in plugin and project settings', () => {
  expect(() =>
    resolveBreakingOptions({}, { value: { policy: { source: 'head' } } }),
  ).toThrow('Set policy.source to current or baseline');
});
