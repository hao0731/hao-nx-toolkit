import {
  readJsonFile,
  type CreateNodesV2,
  type ProjectConfiguration,
} from '@nx/devkit';
import { minimatch } from 'minimatch';
import { posix } from 'node:path';
import {
  parseOpenApiContractMetadata,
  parseOpenApiPluginOptions,
  resolveWorkspacePath,
  type ResolvedOpenApiPluginOptions,
} from '../config';
import { readOpenApiPluginOptions, resolveOpenApiBundle } from '../devkit';
import { openApiBundleExecutor } from '../devkit/contract';

const corePlugin = '@hao-nx-toolkit/openapi';
const lintExecutor = `${corePlugin}:lint`;
const breakingExecutor = `${corePlugin}:breaking`;
const excludedDiscoveryDirectories = new Set([
  'dist',
  'generated',
  'fixtures',
  '__fixtures__',
]);

interface ProjectFiles {
  readonly root: string;
  projectFile?: string;
  packageFile?: string;
  readonly entries: string[];
}

interface PackageConfiguration {
  name?: string;
  scripts?: Record<string, string>;
  nx?: Partial<ProjectConfiguration> & { includedScripts?: string[] };
}

function includesConvention(
  file: string,
  options: ResolvedOpenApiPluginOptions,
): boolean {
  const root = posix.dirname(file);
  return (
    !file.startsWith(options.bundleDirectory + '/') &&
    !root
      .split('/')
      .some((part) => excludedDiscoveryDirectories.has(part.toLowerCase())) &&
    options.include.some((pattern) =>
      minimatch(file, pattern, { dot: true, nonegate: true }),
    )
  );
}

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
  '**/{project.json,package.json,openapi.yaml,openapi.yml,openapi.json}',
  (files, rawOptions, { workspaceRoot, nxJsonConfiguration }) => {
    const registrations = nxJsonConfiguration.plugins?.filter(
      (entry) =>
        (typeof entry === 'string' ? entry : entry.plugin) === corePlugin,
    );
    const options = registrations?.length
      ? readOpenApiPluginOptions(nxJsonConfiguration)
      : parseOpenApiPluginOptions(rawOptions);
    const roots = new Map<string, ProjectFiles>();
    for (const file of new Set(files)) {
      const root = posix.dirname(file);
      const group = roots.get(root) ?? { root, entries: [] };
      roots.set(root, group);
      if (posix.basename(file) === 'project.json') group.projectFile = file;
      else if (posix.basename(file) === 'package.json')
        group.packageFile = file;
      else if (includesConvention(file, options)) group.entries.push(file);
    }

    const names = new Map<string, string>();
    return Array.from(roots.values()).flatMap(
      ({ root, projectFile, packageFile, entries }) => {
        const project = projectFile
          ? readJsonFile<Partial<ProjectConfiguration>>(
              resolveWorkspacePath(workspaceRoot, projectFile, projectFile),
            )
          : {};
        const manifest = packageFile
          ? readJsonFile<PackageConfiguration>(
              resolveWorkspacePath(workspaceRoot, packageFile, packageFile),
            )
          : {};
        const metadata =
          projectFile && project.metadata?.openapi !== undefined
            ? { value: project.metadata.openapi, file: projectFile }
            : packageFile && manifest.nx?.metadata?.openapi !== undefined
              ? { value: manifest.nx.metadata.openapi, file: packageFile }
              : undefined;
        const explicit = metadata !== undefined;
        if (!explicit && !entries.length) return [];
        if (!explicit && entries.length > 1) {
          throw new Error(
            `Multiple OpenAPI entrypoints in "${root}": ${entries.sort().join(', ')}. Set metadata.openapi.entry in project.json to select one.`,
          );
        }

        const source = metadata?.file ?? entries[0];
        const name =
          project.name ??
          manifest.nx?.name ??
          manifest.name ??
          posix.basename(root).toLowerCase();
        const openapi = parseOpenApiContractMetadata(
          explicit ? metadata.value : { entry: posix.basename(entries[0]) },
          source,
        );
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
        const other = names.get(name);
        if (other) {
          throw new Error(
            `${source}: OpenAPI project name "${name}" is also used by ${other}. Choose a unique name in project.json.`,
          );
        }
        names.set(name, source);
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
          [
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
                  ...(!explicit || !projectFile
                    ? { metadata: { openapi } }
                    : {}),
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
          ],
        ];
      },
    );
  },
];
