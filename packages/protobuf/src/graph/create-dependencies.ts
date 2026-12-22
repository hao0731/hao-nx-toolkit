import {
  DependencyType,
  validateDependency,
  type CreateDependencies,
  type ProjectConfiguration,
} from '@nx/devkit';
import { startDependencyDiagnostics } from '../diagnostics/graph';
import { parseProtobufPluginOptions } from '../config/plugin';
import { posix } from 'node:path';
import {
  assertWorkingDirectoryOutsideOutput,
  codegenManifest,
} from '../config/codegen';
import { bundleOutput, protobufBundleExecutor } from '../devkit/contract';
import { otherCodegenOutputs, validateBundles } from './validate-bundles';
import { checkProjectName } from '../generators/locations';

import { validateCodegenTarget } from './validate-generated';

export const createDependencies: CreateDependencies = (rawOptions, context) => {
  const { workspaceRoot, projects, filesToProcess, fileMap } = context;
  const report =
    parseProtobufPluginOptions(rawOptions).onGraphError === 'report'
      ? startDependencyDiagnostics(workspaceRoot, rawOptions)
      : undefined;
  const recover = (project: string, file: string, cause: unknown) => {
    if (!report) throw cause;
    report(project, file, 'PROTOBUF_GRAPH_DEPENDENCY', cause);
  };
  if (report) {
    validateReportedBundles(workspaceRoot, projects, recover);
  } else {
    validateBundles(workspaceRoot, projects);
  }
  const generated = Object.entries(projects)
    .filter(([, project]) => project.metadata?.protobufCodegen === true)
    .flatMap(([source, project]) => {
      const sourceFile = posix.join(project.root, codegenManifest);
      try {
        const settings = validateCodegenTarget(
          workspaceRoot,
          source,
          projects,
          context.nxJsonConfiguration,
        );
        return [{ source, sourceFile, settings }];
      } catch (cause) {
        recover(source, sourceFile, cause);
        return [];
      }
    });
  const otherOutputs = otherCodegenOutputs(projects);
  const links = [];
  for (const { source, sourceFile, settings } of generated) {
    try {
      if (settings.workingDirectory !== undefined) {
        for (const { path } of otherOutputs) {
          assertWorkingDirectoryOutsideOutput(
            sourceFile,
            settings.workingDirectory,
            path,
            false,
          );
        }
        for (const peer of generated) {
          assertWorkingDirectoryOutsideOutput(
            sourceFile,
            settings.workingDirectory,
            peer.settings.outputPath,
          );
        }
      }
      const target = settings.contract;
      checkProjectName(target);
      if (
        source === target ||
        !Object.hasOwn(projects, target) ||
        projects[target].metadata?.protobuf?.config !== 'buf.yaml'
      ) {
        throw new Error(
          `"${sourceFile}" must name a separate Protobuf contract project. Check the contract name and metadata.protobuf.`,
        );
      }
      if (
        !fileMap.projectFileMap[source]?.some(({ file }) => file === sourceFile)
      ) {
        throw new Error(
          `"${sourceFile}" must belong to "${source}" in the Nx file map. Remove any rule ignoring this file.`,
        );
      }
      if (
        !report &&
        !filesToProcess.projectFileMap[source]?.some(
          ({ file }) => file === sourceFile,
        )
      )
        continue;
      const dependency = {
        source,
        target,
        type: DependencyType.static as const,
        sourceFile,
      };
      validateDependency(dependency, context);
      if (report) {
        links.push({ source, target, type: DependencyType.implicit as const });
      } else {
        links.push(dependency);
      }
    } catch (cause) {
      recover(source, sourceFile, cause);
    }
  }
  return links;
};

// Validate each participating project against the complete set of peer roots
// and declared outputs. Ownership checks still see peers with a reported error.
function validateReportedBundles(
  workspaceRoot: string,
  projects: Record<string, ProjectConfiguration>,
  recover: (project: string, file: string, cause: unknown) => void,
) {
  const subjects = Object.entries(projects).filter(
    ([, project]) =>
      project.metadata?.protobuf ||
      project.metadata?.protobufCodegen ||
      Object.values(project.targets ?? {}).some(
        ({ executor }) =>
          executor === '@hao-nx-toolkit/protobuf:check-deletions',
      ),
  );
  const images = Object.entries(projects).flatMap(([name, project]) =>
    Object.entries(project.targets ?? {}).flatMap(([target, config]) => {
      if (config.executor !== protobufBundleExecutor) return [];
      const owner = `${name}:${target}`;
      try {
        return [{ path: bundleOutput(config, owner), owner, project: name }];
      } catch (cause) {
        recover(name, posix.join(project.root, 'buf.yaml'), cause);
        return [];
      }
    }),
  );
  const peers = Object.fromEntries(
    Object.entries(projects).map(([name, project]) => [
      name,
      {
        ...project,
        metadata: undefined,
        targets: Object.fromEntries(
          Object.entries(project.targets ?? {}).filter(
            ([, { executor }]) =>
              executor !== '@hao-nx-toolkit/protobuf:check-deletions',
          ),
        ),
      },
    ]),
  );
  for (const [name, project] of subjects) {
    const file = project.metadata?.protobufCodegen
      ? codegenManifest
      : project.metadata?.protobuf
        ? 'buf.yaml'
        : 'project.json';
    try {
      validateBundles(workspaceRoot, { ...peers, [name]: project }, images);
    } catch (cause) {
      recover(name, posix.join(project.root, file), cause);
    }
  }
}
