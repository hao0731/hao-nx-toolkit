import {
  readJsonFile,
  type ProjectConfiguration,
  type TargetConfiguration,
  type TargetDependencyConfig,
} from '@nx/devkit';
import { posix } from 'node:path';
import { workspacePath } from '../config/files';
import { templateInputs } from '../config/template';
import {
  codegenManifest,
  parseGeneratedConfiguration,
  projectOutput,
} from '../config/generated';
import {
  asyncapiPlugin,
  type ResolvedAsyncApiPluginOptions,
} from '../config/plugin';
import {
  createBundleDependency,
  createBundleInput,
  resolveAsyncApiBundle,
} from '../devkit/contract';

export function generatedTarget(
  workspace: string,
  root: string,
  options: ResolvedAsyncApiPluginOptions,
  file: string,
) {
  const config = parseGeneratedConfiguration(
    readJsonFile(workspacePath(workspace, 'codegen manifest', file)),
  );
  const output = projectOutput(root, config);
  workspacePath(workspace, 'model output', output);
  const template =
    config.mode === 'template'
      ? templateInputs(workspace, config.template)
      : undefined;
  if (config.mode === 'template' && overlaps(output, config.template)) {
    throw new Error(
      'AsyncAPI template and generated output must use separate directories.',
    );
  }
  const bundle = resolveAsyncApiBundle(config.contract, options);
  const target: TargetConfiguration = {
    executor: asyncapiPlugin + ':codegen',
    cache: true,
    dependsOn: [createBundleDependency({ name: config.contract, bundle })],
    inputs: [
      '{projectRoot}/' + codegenManifest,
      ...[
        'nx.json',
        'package.json',
        'package-lock.json',
        'pnpm-lock.yaml',
        'npm-shrinkwrap.json',
        'yarn.lock',
        'bun.lock',
        'bun.lockb',
      ].map((p) => '{workspaceRoot}/' + p),
      createBundleInput({ bundle }),
      {
        externalDependencies: [
          asyncapiPlugin,
          ...(template
            ? Object.keys(template.dependencies)
            : ['@asyncapi/modelina']),
        ],
      },
      ...(config.mode === 'template'
        ? ['{workspaceRoot}/' + config.template + '/**/*']
        : []),
      {
        runtime:
          'node --no-warnings -p "process.version + process.platform + process.arch"',
      },
      ...['NODE_OPTIONS', 'NODE_PATH', 'LANG', 'LC_ALL', 'TZ'].map((env) => ({
        env,
      })),
    ],
    outputs: ['{workspaceRoot}/' + output],
  };
  return { config, output, target };
}

export function checkGeneratedTarget(
  name: string,
  project: ProjectConfiguration,
  output: string,
  targetName: string,
  expected: TargetConfiguration,
) {
  const target = project.targets?.[targetName];
  const prerequisite = expected.dependsOn?.[0] as TargetDependencyConfig;
  if (
    target?.executor !== expected.executor ||
    target?.outputs?.length !== 1 ||
    target.outputs[0] !== '{workspaceRoot}/' + output ||
    (target.options && Object.keys(target.options).length > 0) ||
    (target.configurations && Object.keys(target.configurations).length > 0) ||
    !target.dependsOn?.some(
      (dependency) =>
        typeof dependency === 'object' &&
        JSON.stringify(dependency.projects) ===
          JSON.stringify(prerequisite.projects) &&
        dependency.target === prerequisite.target &&
        dependency.params === 'ignore',
    )
  ) {
    throw new Error(
      name +
        ':' +
        targetName +
        ' must retain the AsyncAPI codegen executor, bundle prerequisite, and exact output.',
    );
  }
}

export function overlaps(first: string, second: string): boolean {
  const a = posix.normalize(first).toLowerCase();
  const b = posix.normalize(second).toLowerCase();
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}
