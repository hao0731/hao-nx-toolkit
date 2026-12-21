import {
  assertEffectiveInputs,
  contractInputs as inferredContractInputs,
} from '../config/cache-inputs';
import {
  assertContractTargetShape,
  contractTargets,
} from '../config/contract-targets';
import {
  DependencyType,
  type CreateDependencies,
  readJsonFile,
} from '@nx/devkit';
import { posix } from 'node:path';
import { templateInputs } from '../config/template';
import {
  codegenManifest,
  overlaps,
  parseGeneratedConfiguration,
} from '../config/generated';
import {
  assertDriftTarget,
  checkGeneratedTarget,
  generatedTarget,
} from './generated';
import { discoverInputs, workspacePath } from '../config/files';
import { parseAsyncApiContractMetadata } from '../config/metadata';
import { asyncapiPlugin, parseAsyncApiPluginOptions } from '../config/plugin';
import { resolveAsyncApiBundle } from '../devkit';

export const createDependencies: CreateDependencies = (
  rawOptions,
  { fileMap, filesToProcess, projects, workspaceRoot },
) => {
  const options = parseAsyncApiPluginOptions(rawOptions);
  const owners = new Map<string, string>();
  for (const [project, files] of Object.entries(fileMap.projectFileMap)) {
    for (const { file } of files) owners.set(file, project);
  }
  const dependencies = [];
  const bundleOutputs = new Map<string, string>();
  const contractInputs = new Set<string>();
  const foreignOutputs = new Map<string, string>();
  for (const [name, project] of Object.entries(projects)) {
    for (const [target, settings] of Object.entries(project.targets ?? {})) {
      if (
        !/^@hao-nx-toolkit\/(?:openapi(?:-go)?|protobuf):(?:bundle|codegen)$/.test(
          settings.executor ?? '',
        )
      )
        continue;
      for (const declaration of settings.outputs ?? []) {
        const path = declaration
          .replace(/^\{workspaceRoot\}\/(?:\.\/)?/, '')
          .replace(/\[([[\]{}()*?])\]/g, '$1');
        foreignOutputs.set(path, name + ':' + target);
      }
    }
  }
  for (const [name, project] of Object.entries(projects)) {
    const governance = project.targets?.[options.checkDeletionsTargetName];
    if (
      governance?.executor === asyncapiPlugin + ':check-deletions' &&
      (governance.cache !== false || governance.continuous)
    ) {
      throw new Error(
        `${name} governance must remain uncached and run to completion.`,
      );
    }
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

    const { bundleTargetName } = options;
    const { output } = resolveAsyncApiBundle(name, options);
    assertContractTargetShape(name, project, options, output);

    const { files, referencesComplete, rulesComplete } = discoverInputs(
      workspaceRoot,
      project.root,
      parseAsyncApiContractMetadata(metadata, name),
    );
    for (const [target, kind, tools] of contractTargets(options)) {
      const actual = project.targets?.[target];
      if (kind === 'breaking' || !actual) continue;
      if (
        actual.cache &&
        (!referencesComplete || (kind === 'lint' && !rulesComplete))
      ) {
        throw new Error(
          `${name}:${target} must remain uncached when AsyncAPI inputs cannot be fully discovered.`,
        );
      }
      assertEffectiveInputs(
        `${name}:${target}`,
        actual.inputs,
        inferredContractInputs(files, tools),
      );
    }
    workspacePath(workspaceRoot, 'AsyncAPI bundle output', output);
    for (const file of files) contractInputs.add(file);
    bundleOutputs.set(name + ':' + bundleTargetName, output);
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
  for (const [label, output] of bundleOutputs) {
    const conflict =
      [...bundleOutputs].find(
        ([other, path]) => other !== label && overlaps(output, path),
      )?.[0] ??
      [...foreignOutputs].find(([path]) => overlaps(output, path))?.[1] ??
      [...contractInputs].find((path) => overlaps(output, path)) ??
      Object.values(projects).find(
        ({ root }) => root !== '.' && overlaps(output, root),
      )?.root;
    if (conflict) {
      throw new Error(
        `${label} bundle output "${output}" overlaps "${conflict}". Set a separate bundleDirectory in nx.json.`,
      );
    }
  }
  const generated = new Set<string>();
  for (const [name, project] of Object.entries(projects)) {
    if (
      !Object.values(project.targets ?? {}).some(
        ({ executor }) => executor === asyncapiPlugin + ':codegen',
      )
    )
      continue;
    const sourceFile = posix.join(project.root, codegenManifest);
    const { config, output, target } = generatedTarget(
      workspaceRoot,
      project.root,
      options,
      sourceFile,
    );
    const contract = projects[config.contract];
    if (
      !contract?.metadata?.asyncapi ||
      contract.targets?.[options.bundleTargetName]?.executor !==
        asyncapiPlugin + ':bundle'
    ) {
      throw new Error(
        name +
          ' must refer to an AsyncAPI contract with an inferred bundle target.',
      );
    }
    checkGeneratedTarget(
      name,
      project,
      output,
      options.codegenTargetName,
      target,
    );
    if (config.generatedMode === 'committed')
      assertDriftTarget(
        name,
        project,
        options.checkGeneratedTargetName,
        target,
      );
    if (
      [...generated, ...bundleOutputs.values(), ...foreignOutputs.keys()].some(
        (path) => overlaps(output, path),
      ) ||
      Object.entries(projects).some(
        ([other, value]) =>
          other !== name && value.root !== '.' && overlaps(output, value.root),
      )
    ) {
      throw new Error(
        'AsyncAPI generated output "' +
          output +
          '" overlaps another project or output.',
      );
    }
    generated.add(output);
    if (config.mode === 'template') {
      const ownersOfTemplate = new Set(
        templateInputs(workspaceRoot, config.template).files.map((file) =>
          owners.get(file),
        ),
      );
      for (const owner of ownersOfTemplate) {
        if (
          owner &&
          owner !== name &&
          owner !== config.contract &&
          owner !== config.modelProject
        ) {
          dependencies.push({
            source: name,
            target: owner,
            type: DependencyType.implicit as const,
          });
        }
      }
      if (config.modelProject) {
        const modelProject = projects[config.modelProject];
        if (!modelProject || config.modelProject === name) {
          throw new Error(
            name + ' must refer to a separate AsyncAPI Go models project.',
          );
        }
        const modelConfig = parseGeneratedConfiguration(
          readJsonFile(
            workspacePath(
              workspaceRoot,
              'model manifest',
              posix.join(modelProject.root, codegenManifest),
            ),
          ),
        );
        if (
          modelConfig.mode !== 'models' ||
          modelConfig.language !== 'go' ||
          modelConfig.contract !== config.contract
        ) {
          throw new Error(
            name +
              ' modelProject must generate Go models from the same contract.',
          );
        }
        dependencies.push({
          source: name,
          target: config.modelProject,
          type: DependencyType.implicit as const,
        });
      }
    }
    if (
      filesToProcess?.projectFileMap[name]?.some(
        ({ file }) => file === sourceFile,
      )
    ) {
      dependencies.push({
        source: name,
        target: config.contract,
        sourceFile,
        type: DependencyType.static as const,
      });
    }
  }
  return dependencies;
};
