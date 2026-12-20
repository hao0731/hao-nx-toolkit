import type { ProjectConfiguration } from '@nx/devkit';
import type { ResolvedOpenApiPluginOptions } from './plugin';

function requirePrerequisite(
  project: ProjectConfiguration,
  name: string,
  target: string,
  prerequisite: string,
  inferMissing: boolean,
): void {
  const authored = project.targets?.[target]?.dependsOn;
  const dependencies = inferMissing
    ? (authored ?? ['...']).map((entry) =>
        entry === '...' ? prerequisite : entry,
      )
    : authored;
  const directlyDependsOn = dependencies?.some((dependency) => {
    if (typeof dependency === 'string') {
      return (
        dependency === prerequisite || dependency === `${name}:${prerequisite}`
      );
    }
    if (dependency.target !== prerequisite || dependency.dependencies)
      return false;
    const projects = dependency.projects;
    return (
      projects === undefined ||
      projects === name ||
      (Array.isArray(projects) &&
        projects.includes(name) &&
        !projects.some((project) => project.startsWith('!')))
    );
  });
  if (!directlyDependsOn || project.targets?.[prerequisite]?.continuous) {
    throw new Error(
      `${project.root}: ${name}:${target} must depend directly on ${name}:${prerequisite} and wait for it to finish. Remove the dependsOn override or add "${prerequisite}" as a same-project dependency and keep the prerequisite non-continuous.`,
    );
  }
}

export function requireCoreTaskOrder(
  project: ProjectConfiguration,
  name: string,
  options: ResolvedOpenApiPluginOptions,
  inferMissing = false,
): void {
  requirePrerequisite(
    project,
    name,
    options.bundleTargetName,
    options.lintTargetName,
    inferMissing,
  );
  requirePrerequisite(
    project,
    name,
    options.breakingTargetName,
    options.bundleTargetName,
    inferMissing,
  );
}
