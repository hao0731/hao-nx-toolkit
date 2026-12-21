import type { TargetConfiguration } from '@nx/devkit';
import { isDeepStrictEqual } from 'node:util';

export const protobufPlugin = '@hao-nx-toolkit/protobuf';

type Inputs = NonNullable<TargetConfiguration['inputs']>;

export function isCachedContractExecutor(executor: string) {
  return (
    executor === 'lint' || executor === 'format-check' || executor === 'bundle'
  );
}

export function contractInputs(root: string): Inputs {
  return [
    '{projectRoot}/**/*',
    '{workspaceRoot}/package.json',
    ...[
      'pnpm-lock.yaml',
      'package-lock.json',
      'npm-shrinkwrap.json',
      'yarn.lock',
      'bun.lock',
      'bun.lockb',
    ].map((file) => '{workspaceRoot}/' + file),
    { externalDependencies: [protobufPlugin, '@bufbuild/buf'] },
    {
      runtime: `node --no-warnings -e "const p=require('node:path');const r=p.dirname(require.resolve('${protobufPlugin}/package.json'));process.stdout.write(require(p.join(r,'dist/tools/cache-identity.js')).bufCacheIdentity(process.cwd(),Buffer.from('${Buffer.from(root).toString('base64')}','base64').toString('utf8')))"`,
    },
    { env: 'NODE_OPTIONS' },
    { env: 'NODE_PATH' },
    { env: 'BUF_CACHE_DIR' },
  ];
}

export function assertContractInputs(
  inputs: Inputs | undefined,
  root: string,
  label: string,
  authored = false,
) {
  if (authored && inputs === undefined) return;
  const retainsInputs =
    (authored && inputs?.includes('...')) ||
    contractInputs(root).every((input) =>
      inputs?.some((entry) => isDeepStrictEqual(input, entry)),
    );
  if (!retainsInputs || hasInputExclusion(inputs)) {
    throw new Error(
      `${label} must retain the inferred Protobuf inputs. Remove the inputs override or use "..." to append additional inputs without exclusions.`,
    );
  }
}

export function hasInputExclusion(inputs: Inputs | undefined) {
  return (
    inputs?.some((entry) =>
      typeof entry === 'string'
        ? entry.startsWith('!')
        : 'fileset' in entry && entry.fileset.startsWith('!'),
    ) ?? false
  );
}

export function assertGovernanceTarget(
  label: string,
  target?: TargetConfiguration,
): void {
  if (
    target?.executor !== protobufPlugin + ':check-deletions' ||
    target.cache !== false ||
    target.continuous
  ) {
    throw new Error(
      `${label} governance must remain uncached and run to completion using the Protobuf deletion check.`,
    );
  }
}
