import type { CreateDependencies, ProjectConfiguration } from '@nx/devkit';
import { realpathSync, statSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { parseOpenApiContractMetadata, resolveWorkspacePath } from '../config';
import { readOpenApiPluginOptions } from '../devkit';
import {
  bundleLocations,
  rejectBundleSourceOverlap,
  rejectDeclaredBundleInputOverlap,
} from '../config/bundle-output';
import { visitContractSources } from '../config/contract-sources';
import { sourceInputs } from './create-nodes';

const lintExecutor = '@hao-nx-toolkit/openapi:lint';
const bundleExecutor = '@hao-nx-toolkit/openapi:bundle';
const breakingExecutor = '@hao-nx-toolkit/openapi:breaking';
const managedExecutors = new Set([
  lintExecutor,
  bundleExecutor,
  breakingExecutor,
]);
function requirePrerequisite(
  project: ProjectConfiguration,
  name: string,
  target: string,
  prerequisite: string,
): void {
  const directlyDependsOn = project.targets?.[target]?.dependsOn?.some(
    (dependency) => {
      if (typeof dependency === 'string') {
        return (
          dependency === prerequisite ||
          dependency === `${name}:${prerequisite}`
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
    },
  );
  if (!directlyDependsOn || project.targets?.[prerequisite]?.continuous) {
    throw new Error(
      `${project.root}: ${name}:${target} must depend directly on ${name}:${prerequisite} and wait for it to finish. Remove the dependsOn override or add "${prerequisite}" as a same-project dependency and keep the prerequisite non-continuous.`,
    );
  }
}

export const createDependencies: CreateDependencies = (_, context) => {
  const { fileMap, projects, workspaceRoot, nxJsonConfiguration } = context;
  const coreConfigured = nxJsonConfiguration.plugins?.some(
    (registration) =>
      (typeof registration === 'string'
        ? registration
        : registration.plugin) === '@hao-nx-toolkit/openapi',
  );
  const options = coreConfigured
    ? readOpenApiPluginOptions(nxJsonConfiguration)
    : undefined;
  const owners = new Map<string, string>();
  for (const [name, files] of Object.entries(fileMap.projectFileMap)) {
    for (const { file } of files) owners.set(file, name);
  }
  const canonicalWorkspace = realpathSync(workspaceRoot);
  let bundles: ReturnType<typeof bundleLocations> | undefined;

  for (const [name, project] of Object.entries(projects)) {
    if (
      !project.metadata?.openapi ||
      !Object.values(project.targets ?? {}).some(
        ({ executor }) =>
          executor !== undefined && managedExecutors.has(executor),
      )
    )
      continue;
    if (options) {
      for (const [setting, executor] of [
        ['lintTargetName', lintExecutor],
        ['bundleTargetName', bundleExecutor],
        ['breakingTargetName', breakingExecutor],
      ] as const) {
        const targetName = options[setting];
        const target = project.targets?.[targetName];
        if (target?.executor !== executor) {
          throw new Error(
            `${project.root}: OpenAPI project "${name}:${targetName}" must use ${executor}. Remove the conflicting target or choose a different ${setting} in nx.json.`,
          );
        }
        if (executor === breakingExecutor && target.cache === true) {
          throw new Error(
            `${project.root}: OpenAPI project "${name}:${targetName}" must not be cached. Remove cache: true so each run can resolve the current baseline.`,
          );
        }
      }
      requirePrerequisite(
        project,
        name,
        options.bundleTargetName,
        options.lintTargetName,
      );
      requirePrerequisite(
        project,
        name,
        options.breakingTargetName,
        options.bundleTargetName,
      );
    }
    const openapi = parseOpenApiContractMetadata(
      project.metadata.openapi,
      `Project "${name}"`,
    );
    for (const [targetName, target] of Object.entries(project.targets ?? {})) {
      if (
        !target.cache ||
        (target.executor !== lintExecutor && target.executor !== bundleExecutor)
      )
        continue;
      const required = sourceInputs(
        openapi.additionalInputs,
        `Project "${name}"`,
      );
      const inputs = new Set(
        target.inputs?.map((input) => JSON.stringify(input)),
      );
      const hasExclusions = target.inputs?.some(
        (input) =>
          (typeof input === 'string' && input.startsWith('!')) ||
          (typeof input === 'object' &&
            'fileset' in input &&
            input.fileset.startsWith('!')),
      );
      if (
        hasExclusions ||
        required.some((input) => !inputs.has(JSON.stringify(input)))
      ) {
        throw new Error(
          `${name}:${targetName} inputs must retain the inferred OpenAPI source filesets and tool inputs. Remove the inputs override or set cache to false.`,
        );
      }
    }
    const allowedProjects = new Set([
      name,
      ...(project.implicitDependencies ?? []),
    ]);
    const outputLocations = (bundles ??= bundleLocations(
      workspaceRoot,
      projects,
    ));
    rejectDeclaredBundleInputOverlap(
      outputLocations,
      workspaceRoot,
      project.root,
      openapi.additionalInputs,
      `Project "${name}"`,
    );
    visitContractSources(
      workspaceRoot,
      project.root,
      openapi,
      checkFile,
      (plugin) => Object.hasOwn(context.externalNodes ?? {}, 'npm:' + plugin),
    );

    function checkFile(file: string, source: string, kind: string): string {
      const path = resolveWorkspacePath(workspaceRoot, file, `${source} input`);
      rejectBundleSourceOverlap(outputLocations, file, path, kind);
      const owner = owners.get(file);
      if (owner === undefined) {
        throw new Error(
          `${source}: OpenAPI input "${file}" cannot be tracked by Nx. Use an existing file assigned to an Nx project and check .gitignore and .nxignore.`,
        );
      }
      if (!allowedProjects.has(owner)) {
        throw new Error(
          `${source}: OpenAPI input "${file}" belongs to "${owner}". Set implicitDependencies of project "${name}" to include "${owner}".`,
        );
      }
      if (
        !statSync(path).isFile() ||
        relative(canonicalWorkspace, realpathSync(path))
          .split(sep)
          .join('/') !== file
      ) {
        throw new Error(
          `${source}: OpenAPI input "${file}" must be a regular file addressed by its tracked path.`,
        );
      }
      return path;
    }
  }
  // Nx supplies the cross-project edges from implicitDependencies.
  return [];
};
