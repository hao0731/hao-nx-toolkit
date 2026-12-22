import { assertEffectiveInputs } from '../config/cache-inputs';
import {
  readJsonFile,
  type ProjectConfiguration,
  type TargetConfiguration,
  type TargetDependencyConfig,
} from '@nx/devkit';
import { workspacePath } from '../config/files';
import { templateInputs } from '../config/template';
import {
  codegenManifest,
  generatedOutputPattern,
  overlaps,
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

function readConfiguration(workspace: string, file: string) {
  return parseGeneratedConfiguration(
    readJsonFile(workspacePath(workspace, 'codegen manifest', file)),
  );
}

function discoverTemplate(
  workspace: string,
  config: ReturnType<typeof readConfiguration>,
) {
  return config.mode === 'template'
    ? templateInputs(workspace, config.template)
    : undefined;
}

export function discoverGenerationInputs(workspace: string, file: string) {
  const config = readConfiguration(workspace, file);
  return { config, template: discoverTemplate(workspace, config) };
}

export function generatedTarget(
  workspace: string,
  root: string,
  options: ResolvedAsyncApiPluginOptions,
  source: string | ReturnType<typeof discoverGenerationInputs>,
) {
  const config =
    typeof source === 'string'
      ? readConfiguration(workspace, source)
      : source.config;
  const output = projectOutput(root, config);
  workspacePath(workspace, 'model output', output);
  const template =
    typeof source === 'string'
      ? discoverTemplate(workspace, config)
      : source.template;
  if (config.mode === 'template' && overlaps(output, config.template)) {
    throw new Error(
      'AsyncAPI template and generated output must use separate directories.',
    );
  }
  const target = codegenTarget(
    config,
    output,
    options,
    template ? Object.keys(template.dependencies) : [],
  );
  return { config, template, output, target };
}

export function codegenTarget(
  config: ReturnType<typeof parseGeneratedConfiguration>,
  output: string,
  options: ResolvedAsyncApiPluginOptions,
  templateDependencies: string[],
): TargetConfiguration {
  const bundle = resolveAsyncApiBundle(config.contract, options);
  return {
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
          ...(config.mode === 'template'
            ? templateDependencies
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
    outputs: [generatedOutputPattern(output)],
  };
}

export function driftTarget(codegen: TargetConfiguration): TargetConfiguration {
  return {
    executor: asyncapiPlugin + ':check-generated',
    cache: false,
    dependsOn: codegen.dependsOn,
    outputs: [],
  };
}

export function assertDriftTarget(
  name: string,
  project: ProjectConfiguration,
  targetName: string,
  codegen: TargetConfiguration,
) {
  const actual = project.targets?.[targetName];
  const expected = driftTarget(codegen);
  if (
    !actual ||
    actual.executor !== expected.executor ||
    actual.cache !== false ||
    actual.continuous ||
    actual.outputs?.length ||
    actual.dependsOn?.length !== 1 ||
    !sameBundleDependency(actual.dependsOn[0], expected.dependsOn?.[0])
  ) {
    throw new Error(
      name +
        ':' +
        targetName +
        ' must keep the AsyncAPI drift executor uncached and depend directly on the contract bundle.',
    );
  }
}

function sameBundleDependency(
  actual: string | TargetDependencyConfig,
  expected: string | TargetDependencyConfig | undefined,
) {
  return (
    typeof actual === 'object' &&
    typeof expected === 'object' &&
    JSON.stringify(actual.projects) === JSON.stringify(expected.projects) &&
    actual.target === expected.target &&
    actual.params === 'ignore' &&
    !actual.dependencies
  );
}

export function checkGeneratedTarget(
  name: string,
  project: ProjectConfiguration,
  targetName: string,
  expected: TargetConfiguration,
) {
  const target = project.targets?.[targetName];
  const prerequisite = expected.dependsOn?.[0];
  if (
    target?.executor !== expected.executor ||
    target?.continuous ||
    target?.outputs?.length !== 1 ||
    target.outputs[0] !== expected.outputs?.[0] ||
    (target.options && Object.keys(target.options).length > 0) ||
    (target.configurations && Object.keys(target.configurations).length > 0) ||
    !target.dependsOn?.some((dependency) =>
      sameBundleDependency(dependency, prerequisite),
    )
  ) {
    throw new Error(
      name +
        ':' +
        targetName +
        ' must retain the AsyncAPI codegen executor, bundle prerequisite, and exact output, and run to completion.',
    );
  }
  assertEffectiveInputs(
    name + ':' + targetName,
    target.inputs,
    expected.inputs ?? [],
  );
}
