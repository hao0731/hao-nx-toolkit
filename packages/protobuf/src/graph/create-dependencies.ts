import {
  DependencyType,
  readJsonFile,
  validateDependency,
  type CreateDependencies,
} from '@nx/devkit';
import { lstatSync } from 'node:fs';
import { join, posix } from 'node:path';
import { safePath } from '../executors/contract';
import { validateBundles } from './validate-bundles';
import { checkProjectName } from '../generators/locations';

import { validateCodegenTarget } from './validate-generated';

export const createDependencies: CreateDependencies = (_options, context) => {
  const { workspaceRoot, projects, filesToProcess, fileMap } = context;
  validateBundles(workspaceRoot, projects);
  const links = [];
  for (const [source, project] of Object.entries(projects)) {
    if (project.metadata?.protobufCodegen !== true) continue;
    validateCodegenTarget(
      workspaceRoot,
      source,
      projects,
      context.nxJsonConfiguration,
    );
    const sourceFile = posix.join(project.root, 'protobuf.codegen.json');
    if (!lstatSync(join(workspaceRoot, sourceFile), { throwIfNoEntry: false }))
      continue;
    const settings = readJsonFile<{ contract: string }>(
      safePath(workspaceRoot, sourceFile),
    );
    const target = settings?.contract;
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
