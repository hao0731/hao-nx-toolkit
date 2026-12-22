import type { CreateNodesV2, TargetConfiguration } from '@nx/devkit';
import { posix } from 'node:path';
import { parseOpenApiGoPluginOptions } from '../config/plugin';
import { codegenOutputPaths } from './paths';
import { checkAuthoredTargets } from './target-conflicts';
import { getCoreDevkit, getGeneratedProjectConfig } from './load';

export const checkGeneratedExecutor =
  '@hao-nx-toolkit/openapi-go:check-generated';
export const codegenExecutor = '@hao-nx-toolkit/openapi-go:codegen';

export function codegenInputs(
  root: string,
  settings: { config: string; templateFiles: string[] },
  bundleInput: { dependentTasksOutputFiles: string },
): NonNullable<TargetConfiguration['inputs']> {
  const escape = (path: string) => path.replace(/[[\]{}]/g, '[$&]');
  return [
    '{projectRoot}/openapi-go.json',
    `{projectRoot}/${escape(posix.relative(root, settings.config))}`,
    ...Array.from(
      new Set(settings.templateFiles),
      (path) => `{workspaceRoot}/${escape(path)}`,
    ),
    bundleInput,
    {
      externalDependencies: [
        '@hao-nx-toolkit/openapi',
        '@hao-nx-toolkit/openapi-go',
      ],
    },
  ];
}

export const createNodesV2: CreateNodesV2 = [
  '**/openapi-go.json',
  async (files, options, context) => {
    if (!files.length) return [];
    const {
      createBundleDependency,
      createBundleInput,
      readOpenApiPluginOptions,
      resolveOpenApiBundle,
    } = getCoreDevkit();
    const { readGeneratedProject } = await getGeneratedProjectConfig();
    const { workspaceRoot, nxJsonConfiguration } = context;
    const { codegenTargetName, checkGeneratedTargetName, onGraphError } =
      parseOpenApiGoPluginOptions(options);
    const core = readOpenApiPluginOptions(nxJsonConfiguration);
    return [...new Set(files)].map((file) => {
      const root = posix.dirname(file);
      const settings = readGeneratedProject(workspaceRoot, root);
      const committed = settings.manifest.generatedMode === 'committed';
      checkAuthoredTargets(workspaceRoot, root, [
        {
          option: 'codegenTargetName',
          name: codegenTargetName,
          executor: codegenExecutor,
        },
        ...(committed
          ? [
              {
                option: 'checkGeneratedTargetName',
                name: checkGeneratedTargetName,
                executor: checkGeneratedExecutor,
              },
            ]
          : []),
      ]);
      const name = settings.manifest.contract;
      const contract = { name, bundle: resolveOpenApiBundle(name, core) };
      const dependsOn = [createBundleDependency(contract)];
      return [
        file,
        {
          projects: {
            [root]: {
              ...(onGraphError === 'report' && {
                metadata: { openApiGoCodegen: true },
              }),
              targets: {
                [codegenTargetName]: {
                  executor: codegenExecutor,
                  cache: true,
                  dependsOn,
                  inputs: codegenInputs(
                    root,
                    settings,
                    createBundleInput(contract),
                  ),
                  outputs: [
                    codegenOutputPaths(
                      root,
                      settings.manifest.outputDirectory,
                      settings.outputDirectory,
                    )[0],
                  ],
                },
                ...(committed
                  ? {
                      [checkGeneratedTargetName]: {
                        executor: checkGeneratedExecutor,
                        cache: false,
                        dependsOn,
                        outputs: [],
                      },
                    }
                  : {}),
              },
            },
          },
        },
      ];
    });
  },
];
