import {
  DependencyType,
  validateDependency,
  type CreateDependencies,
} from '@nx/devkit';
import { posix } from 'node:path';
import {
  assertWorkingDirectoryOutsideOutput,
  codegenManifest,
} from '../config/codegen';
import { otherCodegenOutputs, validateBundles } from './validate-bundles';
import { checkProjectName } from '../generators/locations';

import { validateCodegenTarget } from './validate-generated';

export const createDependencies: CreateDependencies = (_options, context) => {
  const { workspaceRoot, projects, filesToProcess, fileMap } = context;
  validateBundles(workspaceRoot, projects);
  const generated = Object.entries(projects)
    .filter(([, project]) => project.metadata?.protobufCodegen === true)
    .map(([name, project]) => ({
      source: name,
      sourceFile: posix.join(project.root, codegenManifest),
      settings: validateCodegenTarget(
        workspaceRoot,
        name,
        projects,
        context.nxJsonConfiguration,
      ),
    }));
  const otherOutputs = otherCodegenOutputs(projects);
  const links = [];
  for (const { source, sourceFile, settings } of generated) {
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
    links.push(dependency);
  }
  return links;
};
