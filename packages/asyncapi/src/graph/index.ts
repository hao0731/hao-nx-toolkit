import {
  readJsonFile,
  type CreateNodesV2,
  type ProjectConfiguration,
  type TargetConfiguration,
} from '@nx/devkit';
import { posix } from 'node:path';
import { parseAsyncApiContractMetadata } from '../config/metadata';
import { asyncapiPlugin, parseAsyncApiPluginOptions } from '../config/plugin';
import { resolveAsyncApiBundle } from '../devkit/contract';
import { discoverInputs, workspacePath } from '../config/files';
import { codegenManifest } from '../config/generated';
import { driftTarget, generatedTarget } from './generated';
export { createDependencies } from './dependencies';

/** Include actual installed identities so a removed or replaced tool cannot reuse a cached result. */
function installedToolsInput(tools: readonly string[]): { runtime: string } {
  const names = tools.map((tool) => "'" + tool + "'").join(',');
  const script = [
    `[${names}].map(name => {`,
    'try {',
    "const fs = require('node:fs');",
    "const root = 'node_modules/' + name + '/';",
    "const manifest = fs.readFileSync(root + 'package.json');",
    'const pkg = JSON.parse(manifest);',
    "const binary = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.spectral;",
    'const entry = binary || pkg.main;',
    "const hash = require('node:crypto').createHash('sha256').update(manifest);",
    'if (entry) hash.update(fs.readFileSync(root + entry));',
    "return hash.digest('hex');",
    "} catch { return 'unavailable'; }",
    "}).join(',')",
  ].join(' ');
  return { runtime: `node --no-warnings -p "${script}"` };
}

interface PackageConfig {
  name?: string;
  scripts?: Record<string, string>;
  nx?: Partial<ProjectConfiguration> & { includedScripts?: string[] };
}

export const createNodesV2: CreateNodesV2 = [
  '**/{project.json,package.json,asyncapi.codegen.json}',
  (files, rawOptions, context) => {
    const options = parseAsyncApiPluginOptions(rawOptions);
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
    return Array.from(grouped).flatMap(([root, paths]) => {
      const read = (file: string) =>
        workspacePath(context.workspaceRoot, 'project configuration', file);
      const project: Partial<ProjectConfiguration> = paths.project
        ? readJsonFile(read(paths.project))
        : {};
      const manifest: PackageConfig = paths.package
        ? readJsonFile(read(paths.package))
        : {};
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
            manifest.nx?.includedScripts ?? Object.keys(manifest.scripts ?? {})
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
          paths.generated,
        );
        return [
          [
            paths.generated,
            {
              projects: {
                [root]: {
                  targets: {
                    [options.codegenTargetName]: target,
                    ...(config.generatedMode === 'committed' && {
                      [options.checkGeneratedTargetName]: driftTarget(target),
                    }),
                  },
                },
              },
            },
          ],
        ];
      }
      if (project.metadata?.asyncapiGovernance === true && paths.project) {
        const target = options.checkDeletionsTargetName;
        const executor = asyncapiPlugin + ':check-deletions';
        if (
          [project.targets?.[target], manifest.nx?.targets?.[target]].some(
            (config) =>
              config?.command ||
              (config?.executor && config.executor !== executor),
          ) ||
          ((
            manifest.nx?.includedScripts ?? Object.keys(manifest.scripts ?? {})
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
      const source =
        projectMetadata !== undefined ? paths.project : paths.package;
      if (source === undefined) return [];
      const metadata = parseAsyncApiContractMetadata(
        projectMetadata ?? packageMetadata,
        source,
      );
      const { files: inputFiles, referencesComplete } = discoverInputs(
        context.workspaceRoot,
        root,
        metadata,
      );
      const name =
        project.name ??
        manifest.nx?.name ??
        manifest.name ??
        posix.basename(root);
      const { output } = resolveAsyncApiBundle(name, options);
      workspacePath(context.workspaceRoot, 'bundle output', output);
      const outputPattern = `{workspaceRoot}/${output}`;
      const inputs = [
        '{projectRoot}/**/*',
        ...Array.from(
          inputFiles,
          (file) => `{workspaceRoot}/${file.replace(/[[\]{}()*?]/g, '[$&]')}`,
        ),
        ...[
          'nx.json',
          'package.json',
          'pnpm-lock.yaml',
          'package-lock.json',
          'npm-shrinkwrap.json',
          'yarn.lock',
          'bun.lock',
          'bun.lockb',
        ].map((file) => `{workspaceRoot}/${file}`),
        {
          runtime:
            'node --no-warnings -p "process.version + process.platform + process.arch"',
        },
        ...['NODE_OPTIONS', 'NODE_PATH', 'TZ', 'LANG', 'LC_ALL'].map((env) => ({
          env,
        })),
      ];
      const targets: Record<string, TargetConfiguration> = {};
      const availableScripts =
        manifest.nx?.includedScripts ?? Object.keys(manifest.scripts ?? {});
      for (const [target, kind, tools, dependsOn] of [
        [options.validateTargetName, 'validate', ['@asyncapi/parser'], []],
        [
          options.lintTargetName,
          'lint',
          ['@asyncapi/parser', '@stoplight/spectral-cli'],
          [options.validateTargetName],
        ],
        [
          options.bundleTargetName,
          'bundle',
          ['@asyncapi/parser', '@asyncapi/bundler'],
          [options.lintTargetName],
        ],
        [
          options.breakingTargetName,
          'breaking',
          [],
          [options.bundleTargetName],
        ],
      ] as const) {
        const executor = `${asyncapiPlugin}:${kind}`;
        for (const authored of [
          project.targets?.[target],
          manifest.nx?.targets?.[target],
        ]) {
          if (
            authored?.command ||
            (authored?.executor && authored.executor !== executor)
          ) {
            throw new Error(
              `${source}: target "${target}" already has a different executor. Set ${kind}TargetName in nx.json.`,
            );
          }
        }
        if (
          availableScripts.includes(target) &&
          !manifest.nx?.targets?.[target]
        ) {
          throw new Error(
            `${source}: target "${target}" collides with a package script. Set ${kind}TargetName in nx.json.`,
          );
        }
        targets[target] = {
          executor,
          cache: kind !== 'breaking' && referencesComplete,
          inputs: [
            ...inputs,
            installedToolsInput(tools),
            { externalDependencies: [asyncapiPlugin, ...tools] },
          ],
          dependsOn: [...dependsOn],
          outputs: kind === 'bundle' ? [outputPattern] : [],
          ...(kind === 'bundle' ? { options: { output } } : {}),
        };
      }
      return [[source, { projects: { [root]: { targets } } }]];
    });
  },
];
