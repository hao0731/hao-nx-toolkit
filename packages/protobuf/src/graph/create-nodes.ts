import {
  readJsonFile,
  type CreateNodesV2,
  type CreateNodesResult,
  type ProjectConfiguration,
  type TargetConfiguration,
} from '@nx/devkit';
import { lstatSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { escapeOutputPath } from '../config/nx-output';
import { parseProtobufPluginOptions } from '../config/plugin';
import { readBufWorkspace } from '../config/workspace';
import { safePath } from '../executors/contract';
import { checkProjectName } from '../generators/locations';

import { codegenManifest } from '../config/codegen';
import { loadCodegen } from '../tools/codegen-identity';
import { codegenRuntime } from './validate-generated';

const plugin = '@hao-nx-toolkit/protobuf';

export const createNodesV2: CreateNodesV2 = [
  '**/{project.json,package.json}',
  (files, rawOptions, { workspaceRoot }) => {
    const options = parseProtobufPluginOptions(rawOptions);
    const roots = new Map<
      string,
      { projectFile?: string; packageFile?: string }
    >();
    for (const file of files) {
      const root = posix.dirname(file);
      const pair = roots.get(root) ?? {};
      if (posix.basename(file) === 'project.json') pair.projectFile = file;
      else pair.packageFile = file;
      roots.set(root, pair);
    }
    return [...roots].flatMap<[string, CreateNodesResult]>(
      ([root, { projectFile, packageFile }]) => {
        const project: Partial<ProjectConfiguration> = projectFile
          ? readJsonFile(safePath(workspaceRoot, projectFile))
          : {};
        const manifest = packageFile
          ? readJsonFile<{
              name?: string;
              scripts?: Record<string, string>;
              nx?: Partial<ProjectConfiguration> & {
                includedScripts?: string[];
              };
            }>(safePath(workspaceRoot, packageFile))
          : {};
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
          if (root === '.' || metadata !== undefined) {
            throw new Error(
              'Declare a separate Protobuf generated project below the workspace root.',
            );
          }
          const settings = loadCodegen(workspaceRoot, root);
          const target = options.codegenTargetName;
          if (
            project.targets?.[target] ||
            manifest.nx?.targets?.[target] ||
            manifest.scripts?.[target]
          ) {
            throw new Error(
              `Rename Protobuf target "${target}" to preserve the existing target at "${root}".`,
            );
          }
          const drift = options.checkGeneratedTargetName;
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
          const prerequisites: TargetConfiguration['dependsOn'] = [
            {
              projects: [settings.contract],
              target: options.bundleTargetName,
              params: 'ignore',
            },
          ];
          const inputs: NonNullable<TargetConfiguration['inputs']> = [
            '{projectRoot}/' + codegenManifest,
            '{projectRoot}/project.json',
            '{projectRoot}/package.json',
            '{workspaceRoot}/package.json',
            ...[
              'pnpm-lock.yaml',
              'package-lock.json',
              'npm-shrinkwrap.json',
              'yarn.lock',
              'bun.lock',
              'bun.lockb',
            ].map((file) => '{workspaceRoot}/' + file),
            { externalDependencies: [plugin, '@bufbuild/buf'] },
            { dependentTasksOutputFiles: '**/schema.binpb' },
            { runtime: codegenRuntime(root) },
            { env: 'NODE_OPTIONS' },
            { env: 'NODE_PATH' },
            { env: 'BUF_CACHE_DIR' },
          ];
          return [
            [
              projectFile ?? packageFile ?? root,
              {
                projects: {
                  [root]: {
                    metadata: { protobufCodegen: true },
                    targets: {
                      [target]: {
                        executor: plugin + ':codegen',
                        cache: settings.cache,
                        inputs,
                        outputs: [
                          '{workspaceRoot}/' +
                            escapeOutputPath(settings.outputPath),
                        ],
                        dependsOn: prerequisites,
                      },
                      ...(settings.generatedMode === 'committed'
                        ? {
                            [drift]: {
                              executor: plugin + ':check-generated',
                              cache: false,
                              outputs: [],
                              dependsOn: prerequisites,
                            },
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

        const outputPath = posix.join(
          options.bundleDirectory,
          name,
          'schema.binpb',
        );
        safePath(workspaceRoot, outputPath);
        const inputs: NonNullable<TargetConfiguration['inputs']> = [
          '{projectRoot}/**/*',
          '{workspaceRoot}/package.json',
          ...[
            'pnpm-lock.yaml',
            'package-lock.json',
            'npm-shrinkwrap.json',
            'yarn.lock',
            'bun.lock',
            'bun.lockb',
          ].map((file) => '{workspaceRoot}/' + file),
          { externalDependencies: [plugin, '@bufbuild/buf'] },
          {
            runtime: `node -e "const p=require('node:path');const r=p.dirname(require.resolve('${plugin}/package.json'));process.stdout.write(require(p.join(r,'dist/tools/cache-identity.js')).bufCacheIdentity(process.cwd(),Buffer.from('${Buffer.from(root).toString('base64')}','base64').toString('utf8')))"`,
          },
          { env: 'NODE_OPTIONS' },
          { env: 'NODE_PATH' },
          { env: 'BUF_CACHE_DIR' },
        ];
        const targets: Record<string, TargetConfiguration> = {
          [options.lintTargetName]: {
            executor: plugin + ':lint',
            cache: true,
            inputs,
            outputs: [],
          },
          [options.formatCheckTargetName]: {
            executor: plugin + ':format-check',
            cache: true,
            inputs,
            outputs: [],
          },
          [options.formatTargetName]: {
            executor: plugin + ':format',
            cache: false,
            outputs: [],
          },
          [options.breakingTargetName]: {
            executor: plugin + ':breaking',
            dependsOn: [options.bundleTargetName],
            cache: false,
            outputs: [],
          },
          [options.bundleTargetName]: {
            executor: plugin + ':bundle',
            dependsOn: [options.lintTargetName],
            cache: true,
            inputs,
            options: { outputPath },
            outputs: ['{workspaceRoot}/' + escapeOutputPath(outputPath)],
          },
        };
        for (const [target, inferred] of Object.entries(targets)) {
          const scripts =
            manifest.nx?.includedScripts ?? Object.keys(manifest.scripts ?? {});
          const entries = [
            project.targets?.[target],
            manifest.nx?.targets?.[target],
          ];
          if (
            entries.some(
              (entry) =>
                entry?.command ||
                (entry?.executor && entry.executor !== inferred.executor),
            ) ||
            (scripts.includes(target) &&
              Object.hasOwn(manifest.scripts ?? {}, target) &&
              !manifest.nx?.targets?.[target])
          ) {
            throw new Error(
              `${source}: rename Protobuf target "${target}" with the plugin TargetName option to preserve the existing target.`,
            );
          }
        }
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
                  metadata: { protobufModule: modulePath },
                  targets,
                },
              },
            },
          ],
        ];
      },
    );
  },
];
