import {
  DependencyType,
  type CreateDependencies,
  type ProjectConfiguration,
} from '@nx/devkit';
import { discoverInputs } from '../config/files';
import { parseAsyncApiContractMetadata } from '../config/metadata';
import { asyncapiPlugin, parseAsyncApiPluginOptions } from '../config/plugin';
import { resolveAsyncApiBundle } from '../devkit';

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

export const createDependencies: CreateDependencies = (
  rawOptions,
  { fileMap, projects, workspaceRoot },
) => {
  const options = parseAsyncApiPluginOptions(rawOptions);
  const owners = new Map<string, string>();
  for (const [project, files] of Object.entries(fileMap.projectFileMap)) {
    for (const { file } of files) owners.set(file, project);
  }
  const dependencies = [];
  const bundleOutputs = new Set<string>();
  for (const [name, project] of Object.entries(projects)) {
    const metadata = project.metadata?.asyncapi;
    if (
      metadata === undefined ||
      !Object.values(project.targets ?? {}).some(({ executor }) =>
        ['validate', 'lint', 'bundle'].some(
          (kind) => executor === asyncapiPlugin + ':' + kind,
        ),
      )
    )
      continue;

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

    const { output } = resolveAsyncApiBundle(name, options);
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

    const { files } = discoverInputs(
      workspaceRoot,
      project.root,
      parseAsyncApiContractMetadata(metadata, name),
    );
    const normalizedOutput = output.toLowerCase();
    if (
      bundleOutputs.has(normalizedOutput) ||
      Array.from(files).some((file) => file.toLowerCase() === normalizedOutput)
    ) {
      throw new Error(
        `${name}:${bundleTargetName} bundle output "${output}" overlaps another bundle or contract source.`,
      );
    }
    bundleOutputs.add(normalizedOutput);
    const references = new Set<string>();
    for (const file of files) {
      const owner = owners.get(file);
      if (owner && owner !== name) references.add(owner);
    }
    for (const target of references) {
      dependencies.push({
        source: name,
        target,
        type: DependencyType.implicit as const,
      });
    }
  }
  return dependencies;
};
