import {
  readJsonFile,
  type CreateNodesV2,
  type ProjectConfiguration,
  type TargetConfiguration,
} from '@nx/devkit';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { escapeOutputPath } from '../config/nx-output';
import { parseProtobufPluginOptions } from '../config/plugin';
import { readBufWorkspace } from '../config/workspace';
import { safePath } from '../executors/contract';
import { checkProjectName } from '../generators/locations';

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
    return [...roots].flatMap(([root, { projectFile, packageFile }]) => {
      const project: Partial<ProjectConfiguration> = projectFile
        ? readJsonFile(safePath(workspaceRoot, projectFile))
        : {};
      const manifest = packageFile
        ? readJsonFile<{
            name?: string;
            scripts?: Record<string, string>;
            nx?: Partial<ProjectConfiguration> & { includedScripts?: string[] };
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
    });
  },
];
