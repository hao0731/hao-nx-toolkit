import {
  readJsonFile,
  type CreateNodesV2,
  type ProjectConfiguration,
} from '@nx/devkit';
import { parseOpenApiPluginOptions, resolveWorkspacePath } from '../config';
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
    ...new Set(
      additional.map((input) => {
        const path = input.replaceAll('\\', '/');
        const relative = path.replace(
          /^\{(?:workspaceRoot|projectRoot)\}\//,
          '',
        );
        if (
          !relative ||
          /^[!^/]/.test(relative) ||
          relative.includes(':') ||
          relative.split('/').includes('..')
        ) {
          throw new Error(
            `${source} metadata.openapi.additionalInputs must contain positive filesets inside the workspace: "${input}".`,
          );
        }
        return path === relative ? `{projectRoot}/${path}` : path;
      }),
    ),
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
    const projects = readOpenApiProjects(files, options, (file) =>
      readJsonFile(resolveWorkspacePath(workspaceRoot, file, file)),
    );
    return projects.map(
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
        for (const [option, target, executor] of [
          ['lintTargetName', options.lintTargetName, lintExecutor],
          ['bundleTargetName', bundle.target, openApiBundleExecutor],
          ['breakingTargetName', options.breakingTargetName, breakingExecutor],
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
          source,
          {
            projects: {
              [root]: {
                ...(!projectFile
                  ? {
                      name,
                      root,
                      projectType:
                        manifest.nx?.projectType ?? ('library' as const),
                    }
                  : {}),
                ...(!projectFile && !manifest.nx
                  ? { tags: ['type:contract', 'protocol:openapi'] }
                  : {}),
                ...(!explicit || !projectFile ? { metadata: { openapi } } : {}),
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
                    outputs: [`{workspaceRoot}/${bundle.output}`],
                  },
                },
              },
            },
          },
        ];
      },
    );
  },
];
