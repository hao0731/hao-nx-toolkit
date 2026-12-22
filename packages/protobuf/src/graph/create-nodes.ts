import {
  readJsonFile,
  type CreateNodesV2,
  type CreateNodesResult,
  type ProjectConfiguration,
} from '@nx/devkit';
import { lstatSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { inferredContractTargets } from '../config/contract-targets';
import {
  assertContractTargets,
  parseProtobufPluginOptions,
  codegenProjectFiles,
  workspaceCodegenRuntime,
  type PackageProject,
} from '../config/plugin';
import { readBufWorkspace } from '../config/workspace';
import { safePath } from '../executors/contract';
import { diagnostic, recordScannedRoots } from '../diagnostics/graph';
import { checkProjectName } from '../generators/locations';

import { codegenManifest } from '../config/codegen';
import { loadCodegen } from '../tools/codegen-identity';
import { codegenTarget, driftTarget } from './validate-generated';

export const createNodesV2: CreateNodesV2 = [
  '**/{project.json,package.json,protobuf.codegen.json}',
  (files, rawOptions, { workspaceRoot, nxJsonConfiguration }) => {
    const options = parseProtobufPluginOptions(rawOptions);
    recordScannedRoots(workspaceRoot, rawOptions, files);
    const roots = new Map<
      string,
      { projectFile?: string; packageFile?: string; marker?: string }
    >();
    for (const file of files) {
      const root = posix.dirname(file);
      const pair = roots.get(root) ?? {};
      if (posix.basename(file) === 'project.json') pair.projectFile = file;
      else if (posix.basename(file) === codegenManifest) pair.marker = file;
      else pair.packageFile = file;
      roots.set(root, pair);
    }
    return [...roots].flatMap<[string, CreateNodesResult]>(
      ([root, { projectFile, packageFile, marker }]) => {
        const report = options.onGraphError === 'report';
        if (!projectFile && !packageFile && !report) return [];
        const project: Partial<ProjectConfiguration> = projectFile
          ? readJsonFile(safePath(workspaceRoot, projectFile))
          : {};
        const manifest = packageFile
          ? readJsonFile<PackageProject>(safePath(workspaceRoot, packageFile))
          : {};
        const projectName = project.name ?? manifest.nx?.name ?? manifest.name;
        let file = marker ?? projectFile ?? packageFile ?? root;
        let generatedMetadata:
          { protobufCodegen: true; protobufDriftTarget?: string } | undefined;
        let contractMetadata:
          | { protobuf: { config: 'buf.yaml' }; protobufModule: string }
          | undefined;
        try {
          const declared = project.metadata?.protobuf;
          const packaged = manifest.nx?.metadata?.protobuf;
          if (declared !== undefined && packaged !== undefined) {
            throw new Error(
              `Declare metadata.protobuf only once in project.json or package.json at "${root}".`,
            );
          }
          const metadata = declared === undefined ? packaged : declared;
          const generatedPath = safePath(
            workspaceRoot,
            posix.join(root, codegenManifest),
          );
          if (lstatSync(generatedPath, { throwIfNoEntry: false })) {
            file = posix.join(root, codegenManifest);
            if (!projectFile && !packageFile) {
              throw new Error(
                `Add a project.json or package.json beside "${file}" to register its generated project.`,
              );
            }
            if (root === '.' || metadata !== undefined) {
              throw new Error(
                'Declare a separate Protobuf generated project below the workspace root.',
              );
            }
            const settings = loadCodegen(
              workspaceRoot,
              root,
              undefined,
              options.runtime ??
                workspaceCodegenRuntime(
                  nxJsonConfiguration,
                  root,
                  codegenProjectFiles(workspaceRoot, root),
                ),
            );

            const target = options.codegenTargetName;
            const drift = options.checkGeneratedTargetName;
            generatedMetadata = {
              protobufCodegen: true,
              ...(settings.generatedMode === 'committed' && {
                protobufDriftTarget: drift,
              }),
            };
            if (
              project.targets?.[target] ||
              manifest.nx?.targets?.[target] ||
              manifest.scripts?.[target]
            ) {
              throw new Error(
                `Rename Protobuf target "${target}" to preserve the existing target at "${root}".`,
              );
            }
            if (
              settings.generatedMode === 'committed' &&
              (project.targets?.[drift] ||
                manifest.nx?.targets?.[drift] ||
                manifest.scripts?.[drift])
            ) {
              throw new Error(
                `Rename Protobuf target "${drift}" to preserve the existing target at "${root}".`,
              );
            }
            return [
              [
                projectFile ?? packageFile ?? root,
                {
                  projects: {
                    [root]: {
                      metadata: generatedMetadata,
                      targets: {
                        [target]: codegenTarget(
                          root,
                          settings,
                          options.bundleTargetName,
                        ),
                        ...(settings.generatedMode === 'committed'
                          ? {
                              [drift]: driftTarget(
                                settings.contract,
                                options.bundleTargetName,
                              ),
                            }
                          : {}),
                      },
                    },
                  },
                },
              ],
            ];
          }
          if (metadata === undefined) return [];
          const source =
            (declared === undefined ? packageFile : projectFile) ?? root;
          if (root === '.' || metadata?.config !== 'buf.yaml') {
            throw new Error(
              `${source}: adopt a project below the workspace root and set metadata.protobuf.config to "buf.yaml".`,
            );
          }
          const name =
            project.name ??
            manifest.nx?.name ??
            manifest.name ??
            posix.basename(root);
          checkProjectName(name);
          const config = posix.join(root, 'buf.yaml');
          const { modulePath } = readBufWorkspace(
            readFileSync(safePath(workspaceRoot, config), 'utf8'),
            config,
          );
          safePath(workspaceRoot, posix.join(root, modulePath));

          contractMetadata = { protobuf: metadata, protobufModule: modulePath };
          const targets = inferredContractTargets(root, name, options);
          safePath(
            workspaceRoot,
            targets[options.bundleTargetName].options.outputPath,
          );
          assertContractTargets(project, manifest, options, source);
          return [
            [
              source,
              {
                projects: {
                  [root]: {
                    ...(!projectFile
                      ? ({
                          name,
                          root,
                          projectType: manifest.nx?.projectType ?? 'library',
                        } as const)
                      : {}),
                    metadata: contractMetadata,
                    targets,
                  },
                },
              },
            ],
          ];
        } catch (cause) {
          if (!report) throw cause;
          return [
            [
              projectFile ?? packageFile ?? file,
              {
                projects: {
                  [root]: {
                    ...(!projectFile &&
                      !projectName && { name: 'protobuf-diagnostic:' + root }),
                    metadata: {
                      ...generatedMetadata,
                      ...contractMetadata,
                      contractDiagnostics: {
                        protobuf: [
                          diagnostic(
                            cause,
                            file,
                            'PROTOBUF_GRAPH_MANIFEST',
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
