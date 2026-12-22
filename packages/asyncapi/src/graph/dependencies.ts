import {
  assertEffectiveInputs,
  contractInputs as inferredContractInputs,
} from '../config/cache-inputs';
import {
  assertContractTargetShape,
  assertGovernanceTarget,
  contractTargets,
} from '../config/contract-targets';
import {
  DependencyType,
  type CreateDependencies,
  readJsonFile,
} from '@nx/devkit';
import {
  discoveredProjects,
  startDependencyDiagnostics,
} from '../diagnostics/graph';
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
import {
  assertBundleIsolation,
  foreignContractOutputs,
} from '../config/bundle-isolation';
import { resolveAsyncApiBundle } from '../devkit';

export const createDependencies: CreateDependencies = (
  rawOptions,
  { fileMap, filesToProcess, projects, workspaceRoot },
) => {
  const options = parseAsyncApiPluginOptions(rawOptions);
  const report =
    options.onGraphError === 'report'
      ? startDependencyDiagnostics(workspaceRoot, rawOptions)
      : undefined;
  const discovery = report && discoveredProjects(workspaceRoot, rawOptions);
  const recover = (project: string, file: string, cause: unknown) => {
    if (!report) throw cause;
    report(project, file, 'ASYNCAPI_GRAPH_DEPENDENCY', cause);
  };
  const owners = new Map<string, string>();
  for (const [project, files] of Object.entries(fileMap.projectFileMap)) {
    for (const { file } of files) owners.set(file, project);
  }
  const dependencies = [];
  const bundleOutputs = new Map<
    string,
    { name: string; file: string; output: string }
  >();
  const contractInputs = new Set<string>();
  const foreignOutputs = foreignContractOutputs(Object.entries(projects));
  for (const [name, project] of Object.entries(projects)) {
    let file = posix.join(project.root, 'project.json');
    try {
      const governance = project.targets?.[options.checkDeletionsTargetName];
      if (governance?.executor === asyncapiPlugin + ':check-deletions')
        assertGovernanceTarget(
          name,
          options.checkDeletionsTargetName,
          governance,
        );
      const metadata = project.metadata?.asyncapi;
      if (
        metadata === undefined ||
        (report
          ? !discovery?.contracts.has(project.root)
          : !Object.values(project.targets ?? {}).some(({ executor }) =>
              ['validate', 'lint', 'bundle'].some(
                (kind) => executor === asyncapiPlugin + ':' + kind,
              ),
            ))
      )
        continue;

      const { bundleTargetName } = options;
      const { output } = resolveAsyncApiBundle(name, options);
      if (!report) assertContractTargetShape(name, project, options, output);

      const contract = parseAsyncApiContractMetadata(metadata, name);
      file = posix.join(project.root, contract.entry);
      const { files, referencesComplete, rulesComplete } = discoverInputs(
        workspaceRoot,
        project.root,
        contract,
        options.onGraphError === 'report',
      );
      const assertInputs = () => {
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
      };
      if (!report) assertInputs();
      workspacePath(workspaceRoot, 'AsyncAPI bundle output', output);
      for (const file of files) contractInputs.add(file);
      const label = name + ':' + bundleTargetName;
      bundleOutputs.set(label, { name, file, output });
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
      if (report) {
        // Referenced files still participate in affected selection even if
        // another plugin replaced all inferred targets.
        let replaced = false;
        for (const [target, kind] of contractTargets(options)) {
          if (
            project.targets?.[target]?.executor !==
            asyncapiPlugin + ':' + kind
          ) {
            replaced = true;
            recover(
              name,
              file,
              new Error(
                `${name}:${target} must use the AsyncAPI ${kind} executor. Remove the override or choose a distinct ${kind}TargetName.`,
              ),
            );
          }
        }
        if (replaced) continue;
        assertContractTargetShape(name, project, options, output);
      }
      if (report) assertInputs();
    } catch (cause) {
      recover(name, file, cause);
    }
  }
  const outputs = [
    ...Array.from(
      bundleOutputs,
      ([label, { output }]) => [label, output] as const,
    ),
    ...foreignOutputs,
  ];
  for (const [label, { output, name, file }] of bundleOutputs) {
    try {
      assertBundleIsolation(
        label,
        output,
        outputs,
        contractInputs,
        Object.values(projects).map(({ root }) => root),
      );
    } catch (cause) {
      recover(name, file, cause);
    }
  }
  const generated = new Set<string>();
  for (const [name, project] of Object.entries(projects)) {
    if (
      report
        ? !discovery?.generated.has(project.root)
        : !Object.values(project.targets ?? {}).some(
            ({ executor }) => executor === asyncapiPlugin + ':codegen',
          )
    )
      continue;
    const sourceFile = posix.join(project.root, codegenManifest);
    try {
      if (report && owners.get(sourceFile) !== name) {
        throw new Error(
          `"${sourceFile}" must belong to "${name}" in the Nx file map. Track it in the project and remove rules that ignore it.`,
        );
      }
      const { config, output, target } = generatedTarget(
        workspaceRoot,
        project.root,
        options,
        sourceFile,
      );
      const contract = projects[config.contract];
      const hasBundle =
        contract?.targets?.[options.bundleTargetName]?.executor ===
        asyncapiPlugin + ':bundle';
      const knownContract =
        contract?.metadata?.asyncapi &&
        (hasBundle || contract.metadata.asyncapiContract === true);
      if (!knownContract || (!report && !hasBundle)) {
        throw new Error(
          name +
            ' must refer to an AsyncAPI contract with an inferred bundle target.',
        );
      }
      // The graph still needs this edge if an output or merged target is unsafe.
      if (report) {
        dependencies.push({
          source: name,
          target: config.contract,
          type: DependencyType.implicit as const,
        });
      }
      if (report && !hasBundle) {
        recover(
          name,
          sourceFile,
          new Error(
            `${name} must schedule the AsyncAPI bundle for "${config.contract}". Restore the AsyncAPI bundle target or adjust bundleTargetName in nx.json.`,
          ),
        );
      }
      checkGeneratedTarget(name, project, options.codegenTargetName, target);
      if (config.generatedMode === 'committed')
        assertDriftTarget(
          name,
          project,
          options.checkGeneratedTargetName,
          target,
        );
      if (
        [...generated, ...outputs.map(([, path]) => path)].some((path) =>
          overlaps(output, path),
        ) ||
        Object.entries(projects).some(
          ([other, value]) =>
            other !== name &&
            value.root !== '.' &&
            overlaps(output, value.root),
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
        !report &&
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
    } catch (cause) {
      recover(name, sourceFile, cause);
    }
  }
  return dependencies;
};
