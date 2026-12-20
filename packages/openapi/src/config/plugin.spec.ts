import { describe, expect, it } from 'vitest';
import { parseOpenApiPluginOptions } from './plugin';

describe('Core plugin options', () => {
  it('honors custom target names and normalizes the custom bundle directory', () => {
    expect(
      parseOpenApiPluginOptions({
        lintTargetName: 'verify-api',
        bundleTargetName: 'bundle-api',
        breakingTargetName: 'compare-api',
        bundleDirectory: 'output\\OpenAPI bundles',
      }),
    ).toMatchObject({
      lintTargetName: 'verify-api',
      bundleTargetName: 'bundle-api',
      breakingTargetName: 'compare-api',
      bundleDirectory: 'output/OpenAPI bundles',
    });
  });
});
it('reports the conflicting target fields and the source file', () => {
  expect(() =>
    parseOpenApiPluginOptions(
      { lintTargetName: 'publish', bundleTargetName: 'publish' },
      'nx.json',
    ),
  ).toThrow(/nx\.json.*lintTargetName.*bundleTargetName.*publish/);
});

it.each(['./!dist/specs', 'dist/out (API)'])(
  'rejects unsafe Nx bundleDirectory %j',
  (bundleDirectory) => {
    expect(() => parseOpenApiPluginOptions({ bundleDirectory })).toThrow(
      /bundleDirectory.*cannot be safely cached on Nx 23.2/,
    );
  },
);
