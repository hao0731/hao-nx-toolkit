import {
  readJsonFile,
  type CreateNodesResultArray,
  type CreateNodesV2,
  type ProjectConfiguration,
} from '@nx/devkit';
import { parseOpenApiPluginOptions, resolveWorkspacePath } from '../config';
import { diagnostic, targetDiagnostic } from '../diagnostics/graph';
import { additionalInputFilesets } from '../config/contract-sources';
import { escapeNxOutputPath } from '../config/nx-output';
import { readOpenApiPluginOptions, resolveOpenApiBundle } from '../devkit';
import { openApiBundleExecutor } from '../devkit/contract';
import { contractFilesGlob, readOpenApiProjects } from './contract-projects';

const corePlugin = '@hao-nx-toolkit/openapi';
const lintExecutor = `${corePlugin}:lint`;
const breakingExecutor = `${corePlugin}:breaking`;
export function sourceInputs(additional: string[], source: string) {
  return [
    '{projectRoot}/**/*',
    '^{projectRoot}/**/*',
    '{workspaceRoot}/package.json',
    '{workspaceRoot}/pnpm-lock.yaml',
    '{workspaceRoot}/package-lock.json',
    '{workspaceRoot}/npm-shrinkwrap.json',
    '{workspaceRoot}/yarn.lock',
    '{workspaceRoot}/bun.lock',
    '{workspaceRoot}/bun.lockb',
    ...additionalInputFilesets(additional, source),
    { externalDependencies: ['@redocly/cli', corePlugin] },
    { runtime: 'node -p "process.version + process.platform + process.arch"' },
    { env: 'NODE_OPTIONS' },
    { env: 'NODE_PATH' },
    { env: 'FORCE_COLOR' },
    { env: 'NO_COLOR' },
    { env: 'LANG' },
    { env: 'LC_ALL' },
    { env: 'TZ' },
  ];
}

function assertTargetCompatible(
  project: Partial<ProjectConfiguration>,
  name: string,
  file: string,
  target: string,
  option: string,
  executor: string,
): void {
  const authored = project.targets?.[target];
  if (
    authored?.command ||
    (authored?.executor && authored.executor !== executor)
  ) {
    throw new Error(
      `${file}: OpenAPI project "${name}" already uses target "${target}". Set ${option} in nx.json to a different target name.`,
    );
  }
  if (executor === breakingExecutor && authored?.cache === true) {
    throw new Error(
      `${file}: OpenAPI target "${name}:${target}" must not be cached. Remove cache: true so each run can resolve the current baseline.`,
    );
  }
}

export const createNodesV2: CreateNodesV2 = [
  contractFilesGlob,
  (files, rawOptions, { workspaceRoot, nxJsonConfiguration }) => {
    const registrations = nxJsonConfiguration.plugins?.filter(
      (entry) =>
        (typeof entry === 'string' ? entry : entry.plugin) === corePlugin,
    );
    const options = registrations?.length
      ? readOpenApiPluginOptions(nxJsonConfiguration)
      : parseOpenApiPluginOptions(rawOptions);
    const reportMode = options.onGraphError === 'report';
    const problems: CreateNodesResultArray = [];
    const report = (
      root: string,
      source: string,
      name: string,
      cause: unknown,
      needsName: boolean,
      code = 'OPENAPI_GRAPH_MANIFEST',
      discovered?: Partial<ProjectConfiguration>,
    ) => {
      if (!reportMode) throw cause;
      problems.push([
        source,
        {
          projects: {
            [root]: {
              ...(needsName && { name: 'openapi-diagnostic:' + root }),
              ...discovered,
              metadata: {
                ...discovered?.metadata,
                contractDiagnostics: {
                  openapi: [
                    diagnostic(
                      cause,
                      source,
                      code,
                      needsName ? undefined : name,
                    ),
                  ],
                },
              },
            },
          },
        },
      ]);
    };
    const projects = readOpenApiProjects(
      files,
      options,
      (file) => readJsonFile(resolveWorkspacePath(workspaceRoot, file, file)),
      reportMode ? report : undefined,
    );
    const inferred = projects.flatMap<CreateNodesResultArray[number]>(
      ({
        root,
        name,
        source,
        openapi,
        projectFile,
        packageFile,
        project,
        manifest,
        explicit,
      }) => {
        const authoredMetadata = explicit && projectFile;
        const discovered = {
          ...(!projectFile && {
            name,
            root,
            projectType: manifest.nx?.projectType ?? ('library' as const),
          }),
          ...((!authoredMetadata || reportMode) && {
            metadata: {
              ...(!authoredMetadata && { openapi }),
              // Parsed sources participate even if target inference fails.
              ...(reportMode && { openapiContractSource: source }),
            },
          }),
        };
        let code = 'OPENAPI_GRAPH_MANIFEST';
        try {
          const projectRoot =
            root === '.'
              ? workspaceRoot
              : resolveWorkspacePath(workspaceRoot, root, `${source} root`);
          resolveWorkspacePath(
            projectRoot,
            openapi.entry,
            `${source} metadata.openapi.entry`,
          );
          resolveWorkspacePath(
            projectRoot,
            openapi.redoclyConfig,
            `${source} metadata.openapi.redoclyConfig`,
          );
          const bundle = resolveOpenApiBundle(name, options);
          resolveWorkspacePath(
            workspaceRoot,
            bundle.output,
            `${source} bundle output`,
          );
          const inputs = sourceInputs(openapi.additionalInputs, source);
          const scriptNames =
            manifest.nx?.includedScripts ?? Object.keys(manifest.scripts ?? {});
          const packageTargets = {
            ...Object.fromEntries(
              scriptNames.map((script) => [
                script,
                { executor: 'nx:run-script' },
              ]),
            ),
            ...manifest.nx?.targets,
          };
          code = targetDiagnostic;
          for (const [option, target, executor] of [
            ['lintTargetName', options.lintTargetName, lintExecutor],
            ['bundleTargetName', bundle.target, openApiBundleExecutor],
            [
              'breakingTargetName',
              options.breakingTargetName,
              breakingExecutor,
            ],
          ]) {
            if (projectFile)
              assertTargetCompatible(
                project,
                name,
                projectFile,
                target,
                option,
                executor,
              );
            if (packageFile)
              assertTargetCompatible(
                { targets: packageTargets },
                name,
                packageFile,
                target,
                option,
                executor,
              );
          }
          return [
            [
              source,
              {
                projects: {
                  [root]: {
                    ...discovered,
                    targets: {
                      [options.lintTargetName]: {
                        executor: lintExecutor,
                        cache: true,
                        inputs,
                        outputs: [],
                      },
                      [options.breakingTargetName]: {
                        executor: breakingExecutor,
                        dependsOn: [bundle.target],
                        cache: false,
                      },
                      [bundle.target]: {
                        executor: openApiBundleExecutor,
                        cache: true,
                        inputs,
                        dependsOn: [options.lintTargetName],
                        outputs: [
                          `{workspaceRoot}/${escapeNxOutputPath(bundle.output)}`,
                        ],
                      },
                    },
                  },
                },
              },
            ],
          ];
        } catch (cause) {
          report(root, source, name, cause, false, code, discovered);
          return [];
        }
      },
    );
    return [...inferred, ...problems];
  },
];
