import { contractInputs } from '../config/cache-inputs';
import {
  assertContractTargetAvailable,
  contractTargets,
} from '../config/contract-targets';
import {
  readJsonFile,
  type CreateNodesResultArray,
  type CreateNodesV2,
  type ProjectConfiguration,
  type TargetConfiguration,
} from '@nx/devkit';
import { posix } from 'node:path';
import { parseAsyncApiContractMetadata } from '../config/metadata';
import { asyncapiPlugin, parseAsyncApiPluginOptions } from '../config/plugin';
import { resolveAsyncApiBundle } from '../devkit/contract';
import { discoverInputs, workspacePath } from '../config/files';
import {
  diagnostic,
  startDiscovery,
  type AsyncApiInputDiscovery,
  type ContractDiagnostic,
} from '../diagnostics/graph';
import { codegenManifest } from '../config/generated';
import {
  discoverGenerationInputs,
  driftTarget,
  generatedTarget,
} from './generated';
export { createDependencies } from './dependencies';

interface PackageConfig {
  name?: string;
  scripts?: Record<string, string>;
  nx?: Partial<ProjectConfiguration> & { includedScripts?: string[] };
}

export const createNodesV2: CreateNodesV2 = [
  '**/{project.json,package.json,asyncapi.codegen.json}',
  (files, rawOptions, context) => {
    const options = parseAsyncApiPluginOptions(rawOptions);
    const discovered =
      rawOptions && typeof rawOptions === 'object'
        ? startDiscovery(context.workspaceRoot, rawOptions)
        : undefined;
    const grouped = new Map<
      string,
      { project?: string; package?: string; generated?: string }
    >();
    for (const file of files) {
      const root = posix.dirname(file);
      const group = grouped.get(root) ?? {};
      if (posix.basename(file) === 'project.json') group.project = file;
      else if (posix.basename(file) === codegenManifest) group.generated = file;
      else group.package = file;
      grouped.set(root, group);
    }
    return Array.from(grouped).flatMap<CreateNodesResultArray[number]>(
      ([root, paths]) => {
        const read = (file: string) =>
          workspacePath(context.workspaceRoot, 'project configuration', file);
        const project: Partial<ProjectConfiguration> = paths.project
          ? readJsonFile(read(paths.project))
          : {};
        const manifest: PackageConfig = paths.package
          ? readJsonFile(read(paths.package))
          : {};
        const projectName = project.name ?? manifest.nx?.name ?? manifest.name;
        let source = paths.generated ?? paths.project ?? paths.package ?? root;
        let contractMetadata: ProjectConfiguration['metadata'];
        let inputDiagnostics: ContractDiagnostic[] = [];
        const deletionsTarget = options.checkDeletionsTargetName;
        const deletionsExecutor = asyncapiPlugin + ':check-deletions';
        if (
          [project.targets, manifest.nx?.targets].some(
            (targets) =>
              targets?.[deletionsTarget]?.executor === deletionsExecutor,
          )
        ) {
          discovered?.governance.add(root);
        }
        try {
          const projectMetadata = project.metadata?.asyncapi;
          const packageMetadata = manifest.nx?.metadata?.asyncapi;
          if (paths.generated) {
            if (!paths.project && !paths.package)
              throw new Error(
                root + ' has an AsyncAPI manifest without a project.',
              );
            if (projectMetadata !== undefined || packageMetadata !== undefined)
              throw new Error(
                root + ' must be an AsyncAPI contract or generated project.',
              );
            const inputs =
              options.onGraphError === 'report'
                ? discoverGenerationInputs(
                    context.workspaceRoot,
                    paths.generated,
                  )
                : undefined;
            discovered?.generated.add(root);
            const targetName = options.codegenTargetName;
            if (
              [
                project.targets?.[targetName],
                manifest.nx?.targets?.[targetName],
              ].some(
                (target) =>
                  target?.command ||
                  (target?.executor &&
                    target.executor !== asyncapiPlugin + ':codegen'),
              ) ||
              ((
                manifest.nx?.includedScripts ??
                Object.keys(manifest.scripts ?? {})
              ).includes(targetName) &&
                !manifest.nx?.targets?.[targetName])
            ) {
              throw new Error(
                root +
                  ' has a conflicting target. Set codegenTargetName in nx.json.',
              );
            }
            const { config, target } = generatedTarget(
              context.workspaceRoot,
              root,
              options,
              inputs ?? paths.generated,
            );
            return [
              [
                paths.generated,
                {
                  projects: {
                    [root]: {
                      metadata: { asyncapiCodegen: true },
                      targets: {
                        [options.codegenTargetName]: target,
                        ...(config.generatedMode === 'committed' && {
                          [options.checkGeneratedTargetName]:
                            driftTarget(target),
                        }),
                      },
                    },
                  },
                },
              ],
            ];
          }
          if (project.metadata?.asyncapiGovernance === true && paths.project) {
            discovered?.governance.add(root);
            const target = deletionsTarget;
            const executor = deletionsExecutor;
            if (
              [project.targets?.[target], manifest.nx?.targets?.[target]].some(
                (config) =>
                  config?.command ||
                  (config?.executor && config.executor !== executor),
              ) ||
              ((
                manifest.nx?.includedScripts ??
                Object.keys(manifest.scripts ?? {})
              ).includes(target) &&
                !manifest.nx?.targets?.[target])
            ) {
              throw new Error(
                root +
                  ' has a conflicting target. Set checkDeletionsTargetName in nx.json.',
              );
            }
            return [
              [
                paths.project,
                {
                  projects: {
                    [root]: {
                      targets: {
                        [target]: {
                          executor,
                          cache: false,
                        },
                      },
                    },
                  },
                },
              ],
            ];
          }
          if (projectMetadata === undefined && packageMetadata === undefined)
            return [];
          if (projectMetadata !== undefined && packageMetadata !== undefined) {
            throw new Error(
              `${root}: declare metadata.asyncapi in either project.json or package.json#nx once.`,
            );
          }
          const configFile =
            projectMetadata !== undefined ? paths.project : paths.package;
          if (configFile === undefined) return [];
          source = configFile;
          const metadata = parseAsyncApiContractMetadata(
            projectMetadata ?? packageMetadata,
            source,
          );
          const {
            files: inputFiles,
            referencesComplete,
            rulesComplete,
            inputErrors,
          } = discoverInputs(
            context.workspaceRoot,
            root,
            metadata,
            options.onGraphError === 'report',
          );
          const name =
            project.name ??
            manifest.nx?.name ??
            manifest.name ??
            posix.basename(root);
          // Nx's package plugin constructs its own metadata. Pass through the
          // AsyncAPI declarations used by executors and graph consumers.
          const packageBreaking = manifest.nx?.metadata?.asyncapiBreaking;
          const inputs: AsyncApiInputDiscovery = {
            source,
            files: [...inputFiles],
            referencesComplete,
            rulesComplete,
            safetyFiles:
              options.onGraphError === 'report' ||
              (referencesComplete && rulesComplete)
                ? [...inputFiles]
                : [
                    ...discoverInputs(
                      context.workspaceRoot,
                      root,
                      metadata,
                      true,
                    ).files,
                  ],
          };
          contractMetadata = {
            asyncapi: metadata,
            asyncapiInputDiscovery: inputs,
            ...(options.onGraphError === 'report' && {
              asyncapiContract: true,
            }),
            ...(packageBreaking !== undefined && {
              asyncapiBreaking: packageBreaking,
            }),
          };
          inputDiagnostics = inputErrors.map(({ file, cause }) =>
            diagnostic(cause, file, 'ASYNCAPI_GRAPH_INPUT', name),
          );
          discovered?.contracts.add(root);
          const claim = resolveAsyncApiBundle(name, options);
          // Nx combines claims from the manifests each registration selected.
          // Keep the claim even if the target cannot be inferred.
          inputs.bundleClaims = [claim];
          const { output } = claim;
          workspacePath(context.workspaceRoot, 'bundle output', output);
          const outputPattern = `{workspaceRoot}/${output}`;
          const targets: Record<string, TargetConfiguration> = {};
          for (const [target, kind, tools, dependsOn] of contractTargets(
            options,
          )) {
            const executor = assertContractTargetAvailable(
              configFile,
              target,
              kind,
              project,
              manifest,
            );
            targets[target] = {
              executor,
              cache:
                kind !== 'breaking' &&
                referencesComplete &&
                (kind !== 'lint' || rulesComplete),
              inputs: contractInputs(inputFiles, tools),
              dependsOn: [...dependsOn],
              outputs: kind === 'bundle' ? [outputPattern] : [],
              ...(kind === 'bundle' ? { options: { output } } : {}),
            };
          }
          return [
            [
              configFile,
              {
                projects: {
                  [root]: {
                    metadata: {
                      ...contractMetadata,
                      ...(inputDiagnostics.length && {
                        contractDiagnostics: { asyncapi: inputDiagnostics },
                      }),
                    },
                    targets,
                  },
                },
              },
            ],
          ];
        } catch (cause) {
          if (options.onGraphError !== 'report') throw cause;
          return [
            [
              source,
              {
                projects: {
                  [root]: {
                    ...(!paths.project &&
                      !projectName && { name: 'asyncapi-diagnostic:' + root }),
                    metadata: {
                      ...contractMetadata,
                      contractDiagnostics: {
                        asyncapi: [
                          ...inputDiagnostics,
                          diagnostic(
                            cause,
                            source,
                            'ASYNCAPI_GRAPH_MANIFEST',
                            projectName,
                          ),
                        ],
                      },
                    },
                  },
                },
              },
            ],
          ];
        }
      },
    );
  },
];
