import { assertInputExtension } from './cache-inputs';
import type { ProjectConfiguration, TargetConfiguration } from '@nx/devkit';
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

function requirePrerequisite(
  project: ProjectConfiguration,
  name: string,
  target: string,
  prerequisite: string,
): void {
  const present = project.targets?.[target]?.dependsOn?.some((dependency) => {
    if (typeof dependency === 'string')
      return (
        dependency === prerequisite || dependency === `${name}:${prerequisite}`
      );
    if (dependency.target !== prerequisite || dependency.dependencies)
      return false;
    const projects = dependency.projects;
    return (
      projects === undefined ||
      projects === name ||
      (Array.isArray(projects) &&
        projects.includes(name) &&
        !projects.some((item) => item.startsWith('!')))
    );
  });
  if (!present || project.targets?.[prerequisite]?.continuous) {
    throw new Error(
      `${name}:${target} must depend on ${name}:${prerequisite}. Keep the inferred dependsOn entry and wait for the prerequisite to complete.`,
    );
  }
}

export function assertContractTargetShape(
  name: string,
  project: ProjectConfiguration,
  options: ResolvedAsyncApiPluginOptions,
  output: string,
) {
  const { validateTargetName, lintTargetName, bundleTargetName } = options;
  for (const [target, kind] of [
    [validateTargetName, 'validate'],
    [lintTargetName, 'lint'],
    [bundleTargetName, 'bundle'],
  ]) {
    if (project.targets?.[target]?.executor !== asyncapiPlugin + ':' + kind) {
      throw new Error(
        `${name}:${target} must use the AsyncAPI ${kind} executor. Remove the override or choose a distinct ${kind}TargetName.`,
      );
    }
  }
  requirePrerequisite(project, name, lintTargetName, validateTargetName);
  requirePrerequisite(project, name, bundleTargetName, lintTargetName);
  const breaking = project.targets?.[options.breakingTargetName];
  if (breaking?.executor === asyncapiPlugin + ':breaking') {
    if (breaking.cache !== false || breaking.continuous)
      throw new Error(
        `${name} compatibility comparison must remain uncached and run to completion.`,
      );
    requirePrerequisite(
      project,
      name,
      options.breakingTargetName,
      bundleTargetName,
    );
  }

  const bundle = project.targets?.[bundleTargetName];
  if (
    bundle?.options?.output !== output ||
    bundle.outputs?.length !== 1 ||
    bundle.outputs[0] !== `{workspaceRoot}/${output}`
  ) {
    throw new Error(
      `${name}:${bundleTargetName} must retain the exact inferred AsyncAPI bundle file. Set bundleDirectory in nx.json to change its location.`,
    );
  }
}

export function assertGovernanceTarget(
  name: string,
  target: string,
  config: TargetConfiguration,
) {
  if (config.cache !== false || config.continuous)
    throw new Error(
      `${name}:${target} governance must remain uncached and run to completion.`,
    );
}
