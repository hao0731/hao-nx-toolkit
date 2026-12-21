import { assertInputExtension } from './cache-inputs';
import type { ProjectConfiguration } from '@nx/devkit';
import { asyncapiPlugin, type ResolvedAsyncApiPluginOptions } from './plugin';

export function contractTargets(options: ResolvedAsyncApiPluginOptions) {
  return [
    [options.validateTargetName, 'validate', ['@asyncapi/parser'], []],
    [
      options.lintTargetName,
      'lint',
      ['@asyncapi/parser', '@stoplight/spectral-cli'],
      [options.validateTargetName],
    ],
    [
      options.bundleTargetName,
      'bundle',
      ['@asyncapi/parser', '@asyncapi/bundler'],
      [options.lintTargetName],
    ],
    [options.breakingTargetName, 'breaking', [], [options.bundleTargetName]],
  ] as const;
}

export function assertContractTargetAvailable(
  source: string,
  target: string,
  kind: string,
  project?: Partial<ProjectConfiguration>,
  manifest?: {
    scripts?: Record<string, string>;
    nx?: Partial<ProjectConfiguration> & { includedScripts?: string[] };
  },
): string {
  const availableScripts =
    manifest?.nx?.includedScripts ?? Object.keys(manifest?.scripts ?? {});
  const executor = `${asyncapiPlugin}:${kind}`;
  for (const authored of [
    project?.targets?.[target],
    manifest?.nx?.targets?.[target],
  ]) {
    if (kind !== 'breaking') {
      assertInputExtension(`${source}:${target}`, authored?.inputs);
    }
    if (
      authored?.command ||
      (authored?.executor && authored.executor !== executor)
    ) {
      throw new Error(
        `${source}: target "${target}" already has a different executor. Set ${kind}TargetName in nx.json.`,
      );
    }
  }
  const packageTarget = manifest?.nx?.targets?.[target];
  // Nx keeps the script executor when package.json only tweaks target settings.
  if (availableScripts.includes(target) && !packageTarget?.executor) {
    throw new Error(
      `${source}: target "${target}" collides with a package script. Set ${kind}TargetName in nx.json.`,
    );
  }
  return executor;
}
