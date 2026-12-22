import type {
  NxJsonConfiguration,
  ProjectConfiguration,
  TargetConfiguration,
} from '@nx/devkit';
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { hasInputExclusion } from '../config/contract-inputs';
import { codegenManifest, overlaps } from '../config/codegen';
import { codegenProjectFiles, workspaceCodegenRuntime } from '../config/plugin';
import { escapeOutputPath } from '../config/nx-output';
import { protobufBundleExecutor } from '../devkit/contract';
import { loadCodegen } from '../tools/codegen-identity';

const plugin = '@hao-nx-toolkit/protobuf';
export const codegenExecutor = plugin + ':codegen';

export function driftTarget(
  contract: string,
  bundle: string,
): TargetConfiguration & { executor: string } {
  return {
    executor: plugin + ':check-generated',
    cache: false,
    outputs: [],
    dependsOn: [{ projects: [contract], target: bundle, params: 'ignore' }],
  };
}

export function assertDriftTarget(
  label: string,
  actual: TargetConfiguration | undefined,
  contract: string,
  bundle: string,
  allowPrerequisites = false,
) {
  const dependencies = actual?.dependsOn ?? [];
  if (
    actual?.executor !== plugin + ':check-generated' ||
    actual.cache !== false ||
    actual.continuous ||
    actual.outputs?.length !== 0 ||
    (!allowPrerequisites && dependencies.length !== 1) ||
    !dependsOnBundle(dependencies, contract, bundle)
  ) {
    throw new Error(
      `${label} must retain the Protobuf drift executor, remain uncached and non-continuous, declare no outputs, and depend directly on the contract bundle${allowPrerequisites ? '' : ' only'}.`,
    );
  }
}

export function codegenRuntime(root: string): string {
  const encoded = Buffer.from(root).toString('base64');
  // Node startup warnings may include a process ID, which destabilizes the Nx runtime hash.
  return `node --no-warnings -e "const p=require('node:path');const r=p.dirname(require.resolve('${plugin}/package.json'));process.stdout.write(require(p.join(r,'dist/tools/codegen-identity.js')).codegenIdentity(process.cwd(),Buffer.from('${encoded}','base64').toString('utf8')))"`;
}

type CodegenSettings = {
  contract: string;
  cache: boolean;
  outputPath: string;
  templateFile?: string;
  additionalInputs?: string[];
};

export function codegenTarget(
  root: string,
  {
    contract,
    cache,
    outputPath,
    templateFile,
    additionalInputs,
  }: CodegenSettings,
  bundle: string,
): TargetConfiguration & { executor: string } {
  const prerequisites: TargetConfiguration['dependsOn'] = [
    {
      projects: [contract],
      target: bundle,
      params: 'ignore',
    },
  ];
  const inputs: NonNullable<TargetConfiguration['inputs']> = [
    '{projectRoot}/' + codegenManifest,
    ...(templateFile
      ? ['{projectRoot}/' + escapeOutputPath(templateFile)]
      : []),
    ...(additionalInputs ?? []),
    '{projectRoot}/project.json',
    '{projectRoot}/package.json',
    '{workspaceRoot}/package.json',
    '{workspaceRoot}/nx.json',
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
    ...(cache ? [{ runtime: codegenRuntime(root) }] : []),
    { env: 'NODE_OPTIONS' },
    { env: 'NODE_PATH' },
    { env: 'BUF_CACHE_DIR' },
  ];
  return {
    executor: codegenExecutor,
    cache,
    inputs,
    outputs: ['{workspaceRoot}/' + escapeOutputPath(outputPath)],
    dependsOn: prerequisites,
  };
}

export function assertCodegenTarget(
  label: string,
  target: TargetConfiguration | undefined,
  root: string,
  settings: CodegenSettings,
  bundle: string | undefined,
): asserts bundle is string {
  if (
    target?.executor !== codegenExecutor ||
    target.continuous ||
    (!settings.cache && target.cache !== false) ||
    !bundle ||
    target.outputs?.length !== 1 ||
    target.outputs[0] !==
      '{workspaceRoot}/' + escapeOutputPath(settings.outputPath) ||
    !codegenTarget(root, settings, bundle).inputs?.every((required) =>
      target.inputs?.some((input) => isDeepStrictEqual(input, required)),
    ) ||
    hasInputExclusion(target.inputs) ||
    !dependsOnBundle(target.dependsOn ?? [], settings.contract, bundle)
  ) {
    throw new Error(
      `${label} must retain the inferred non-continuous Protobuf codegen target, output, inputs and bundle dependency. Check target overrides and plugin registration.`,
    );
  }
}

function dependsOnBundle(
  dependencies: NonNullable<TargetConfiguration['dependsOn']>,
  contract: string,
  bundle: string,
): boolean {
  return dependencies.some(
    (item) =>
      typeof item === 'object' &&
      Array.isArray(item.projects) &&
      item.projects.length === 1 &&
      item.projects[0] === contract &&
      item.target === bundle &&
      item.params === 'ignore' &&
      !item.dependencies,
  );
}

export function validateCodegenTarget(
  workspaceRoot: string,
  name: string,
  projects: Record<string, ProjectConfiguration>,
  nx: NxJsonConfiguration,
  allowMissingTarget = false,
) {
  const project = projects[name];
  const settings = loadCodegen(
    workspaceRoot,
    project.root,
    undefined,
    workspaceCodegenRuntime(
      nx,
      project.root,
      codegenProjectFiles(workspaceRoot, project.root),
    ),
  );

  const target = Object.values(project.targets ?? {}).filter(
    (item) => item.executor === codegenExecutor,
  );
  const parent = Object.hasOwn(projects, settings.contract)
    ? projects[settings.contract]
    : undefined;
  const bundle = Object.entries(parent?.targets ?? {}).find(
    ([, candidate]) => candidate.executor === protobufBundleExecutor,
  )?.[0];
  const missingTarget = allowMissingTarget && target.length === 0 && !!bundle;
  if (!missingTarget) {
    assertCodegenTarget(
      name,
      target.length === 1 ? target[0] : undefined,
      project.root,
      settings,
      bundle,
    );
    if (settings.generatedMode === 'committed') {
      const drift = project.metadata?.protobufDriftTarget as string | undefined;
      assertDriftTarget(
        `${name}:${drift ?? 'check-generated'}`,
        drift ? project.targets?.[drift] : undefined,
        settings.contract,
        bundle,
        settings.runtime.type === 'docker' && settings.runtime.mode === 'build',
      );
    }
  }
  for (const [otherName, other] of Object.entries(projects)) {
    const root = posix.normalize(other.root).replace(/\/$/, '');
    if (
      otherName !== name &&
      root !== '.' &&
      overlaps(root, settings.outputPath)
    ) {
      throw new Error(
        `Protobuf output "${settings.outputPath}" overlaps project root "${root}".`,
      );
    }
  }
  return { settings, missingTarget };
}
