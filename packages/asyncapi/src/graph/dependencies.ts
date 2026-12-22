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
  type AsyncApiInputDiscovery,
} from '../diagnostics/graph';
import { posix } from 'node:path';
import {
  codegenManifest,
  overlaps,
  parseGeneratedConfiguration,
} from '../config/generated';
import {
  assertDriftTarget,
  checkGeneratedTarget,
  discoverGenerationInputs,
  generatedTarget,
} from './generated';
import { discoverInputs, workspacePath } from '../config/files';
import { parseAsyncApiContractMetadata } from '../config/metadata';
import {
  asyncapiPlugin,
  matchesPluginManifest,
  parseAsyncApiPluginOptions,
} from '../config/plugin';
import {
  assertBundleIsolation,
  foreignContractOutputs,
} from '../config/bundle-isolation';
import { resolveAsyncApiBundle } from '../devkit';

export const createDependencies: CreateDependencies = (
  rawOptions,
  { fileMap, filesToProcess, nxJsonConfiguration, projects, workspaceRoot },
) => {
  const options = parseAsyncApiPluginOptions(rawOptions);
  const report =
    options.onGraphError === 'report'
      ? startDependencyDiagnostics(workspaceRoot, rawOptions)
      : undefined;
  const discovery = discoveredProjects(workspaceRoot, rawOptions);
  const registrations =
    nxJsonConfiguration.plugins?.filter(
      (entry) =>
        (typeof entry === 'string' ? entry : entry.plugin) === asyncapiPlugin,
    ) ?? [];
  // Nx supplies no options identity for registrations with omitted options.
  // Those registrations all use the same settings and policy.
  const defaultRegistrations = registrations.filter(
    (entry) => typeof entry === 'string' || entry.options === undefined,
  );
  const selectedByDefaultRegistration = (file: string) =>
    registrations.length <= 1 ||
    defaultRegistrations.some((entry) => matchesPluginManifest(file, entry));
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
  // Nx merges discovery results from every registration before dependencies.
  // Use those participating inputs for safety, even when a target was rejected.
  const participatingOutputs: Array<readonly [string, string]> = [];
  for (const [name, project] of Object.entries(projects)) {
    const discovered: AsyncApiInputDiscovery | undefined =
      project.metadata?.asyncapiInputDiscovery;
    if (Array.isArray(discovered?.safetyFiles))
      for (const file of discovered.safetyFiles) contractInputs.add(file);
    if (Array.isArray(discovered?.bundleClaims)) {
      for (const claim of discovered.bundleClaims) {
        if (
          typeof claim?.target === 'string' &&
          typeof claim.output === 'string'
        ) {
          participatingOutputs.push([name + ':' + claim.target, claim.output]);
        }
      }
    }
  }
  const foreignOutputs = foreignContractOutputs(Object.entries(projects));
  for (const [name, project] of Object.entries(projects)) {
    let file = posix.join(project.root, 'project.json');
    try {
      const governance = project.targets?.[options.checkDeletionsTargetName];
      if (
        governance?.executor === asyncapiPlugin + ':check-deletions' &&
        (registrations.length <= 1 ||
          (discovery
            ? discovery.governance.has(project.root)
            : selectedByDefaultRegistration(file)))
      ) {
        try {
          assertGovernanceTarget(
            name,
            options.checkDeletionsTargetName,
            governance,
          );
        } catch (cause) {
          recover(name, file, cause);
        }
      }
      const metadata = project.metadata?.asyncapi;
      const discovered: AsyncApiInputDiscovery | undefined =
        project.metadata?.asyncapiInputDiscovery;
      if (
        metadata === undefined ||
        (discovery
          ? !discovery.contracts.has(project.root)
          : report ||
            !selectedByDefaultRegistration(discovered?.source ?? file) ||
            !Object.values(project.targets ?? {}).some(({ executor }) =>
              ['validate', 'lint', 'bundle'].some(
                (kind) => executor === asyncapiPlugin + ':' + kind,
              ),
            ))
      )
        continue;

      const bundle = report ? undefined : resolveAsyncApiBundle(name, options);
      if (bundle)
        assertContractTargetShape(name, project, options, bundle.output);

      const contract = parseAsyncApiContractMetadata(metadata, name);
      file = posix.join(project.root, contract.entry);
      const { files, referencesComplete, rulesComplete } =
        discovered ??
        discoverInputs(workspaceRoot, project.root, contract, !!report);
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
      if (bundle) {
        assertInputs();
        workspacePath(workspaceRoot, 'AsyncAPI bundle output', bundle.output);
      }
      for (const file of files) contractInputs.add(file);
      const references = new Set<string>();
      for (const file of files) {
        const owner = owners.get(file);
        if (owner && owner !== name && Object.hasOwn(projects, owner))
          references.add(owner);
      }
      for (const target of references) {
        dependencies.push({
          source: name,
          target,
          type: DependencyType.implicit as const,
        });
      }
      const { target: bundleTarget, output } =
        bundle ?? resolveAsyncApiBundle(name, options);
      bundleOutputs.set(name + ':' + bundleTarget, { name, file, output });
      if (report) {
        workspacePath(workspaceRoot, 'AsyncAPI bundle output', output);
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
    ...participatingOutputs,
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
    const sourceFile = posix.join(project.root, codegenManifest);
    if (
      discovery
        ? !discovery.generated.has(project.root)
        : report ||
          !selectedByDefaultRegistration(sourceFile) ||
          !Object.values(project.targets ?? {}).some(
            ({ executor }) => executor === asyncapiPlugin + ':codegen',
          )
    )
      continue;
    try {
      if (report && owners.get(sourceFile) !== name) {
        throw new Error(
          `"${sourceFile}" must belong to "${name}" in the Nx file map. Track it in the project and remove rules that ignore it.`,
        );
      }
      const effective = report
        ? undefined
        : generatedTarget(workspaceRoot, project.root, options, sourceFile);
      const inputs =
        effective ?? discoverGenerationInputs(workspaceRoot, sourceFile);
      const { config, template } = inputs;
      const contract = Object.hasOwn(projects, config.contract)
        ? projects[config.contract]
        : undefined;
      const hasBundle =
        contract?.targets?.[options.bundleTargetName]?.executor ===
        asyncapiPlugin + ':bundle';
      const knownContract =
        contract?.metadata?.asyncapi &&
        (hasBundle || contract.metadata.asyncapiContract === true);
      const validContract = config.contract !== name && knownContract;
      const linked = new Set<string>();
      const addEdge = (target: string) => {
        if (
          target === name ||
          !Object.hasOwn(projects, target) ||
          linked.has(target)
        )
          return;
        linked.add(target);
        dependencies.push({
          source: name,
          target,
          type: DependencyType.implicit as const,
        });
      };
      if (!validContract || (!report && !hasBundle)) {
        recover(
          name,
          sourceFile,
          new Error(
            name +
              ' must refer to an AsyncAPI contract with an inferred bundle target.',
          ),
        );
      }
      // The graph still needs this edge if an output or merged target is unsafe.
      if (report && validContract) addEdge(config.contract);
      if (report && validContract && !hasBundle) {
        recover(
          name,
          sourceFile,
          new Error(
            `${name} must schedule the AsyncAPI bundle for "${config.contract}". Restore the AsyncAPI bundle target or adjust bundleTargetName in nx.json.`,
          ),
        );
      }
      const addTemplateDependencies = () => {
        if (config.mode !== 'template') return;
        for (const file of template?.files ?? []) {
          const owner = owners.get(file);
          if (
            owner &&
            (report ||
              (owner !== config.contract && owner !== config.modelProject))
          ) {
            addEdge(owner);
          }
        }
        const model = config.modelProject;
        if (!model) return;
        try {
          const modelProject = Object.hasOwn(projects, model)
            ? projects[model]
            : undefined;
          if (!modelProject || model === name || model === config.contract) {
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
          addEdge(model);
        } catch (cause) {
          if (!report) throw cause;
          recover(name, sourceFile, cause);
        }
      };
      if (report) addTemplateDependencies();
      const { output, target } =
        effective ??
        generatedTarget(workspaceRoot, project.root, options, inputs);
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
      // Keep the legacy single-registration throw policy while applying
      // participating-input protection in report and multi-registration graphs.
      if (report || registrations.length > 1) {
        const source = [...contractInputs].find((file) =>
          overlaps(output, file),
        );
        if (source) {
          throw new Error(
            `${name}:${options.codegenTargetName} generated output "${output}" overlaps "${source}". Set a separate outputDirectory in ${sourceFile}.`,
          );
        }
      }
      generated.add(output);
      if (!report) addTemplateDependencies();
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
