import { readJsonFile, type ProjectConfiguration } from '@nx/devkit';
import { overlaps } from '../config/codegen';
import { escapeOutputPath } from '../config/nx-output';
import { relativePath } from '../generators/locations';
import {
  assertContractInputs,
  assertGovernanceTarget,
  isCachedContractExecutor,
  protobufPlugin,
} from '../config/contract-inputs';
import { posix } from 'node:path';
import { bundleOutput, protobufBundleExecutor } from '../devkit/contract';
import { safePath } from '../executors/contract';
import { codegenExecutor } from './validate-generated';

const outputExecutors = new Set([
  codegenExecutor,
  '@hao-nx-toolkit/asyncapi:bundle',
  '@hao-nx-toolkit/asyncapi:codegen',
  '@hao-nx-toolkit/openapi:bundle',
  '@hao-nx-toolkit/openapi-go:codegen',
]);

const directoryOutputExecutors = new Set([
  '@hao-nx-toolkit/asyncapi:codegen',
  '@hao-nx-toolkit/openapi-go:codegen',
]);

export type ContractOutput = { path: string; owner: string; project: string };

type OutputOwner = Omit<ContractOutput, 'path'> & { executor: string };
type DeclaredOutput = OutputOwner & { path: string };

export function declaredOutputs(
  projects: Record<string, ProjectConfiguration>,
  onInvalid?: (output: OutputOwner, cause: unknown) => void,
  executors = outputExecutors,
) {
  const outputs: DeclaredOutput[] = [];
  for (const [name, project] of Object.entries(projects)) {
    for (const [target, config] of Object.entries(project.targets ?? {})) {
      if (!config.executor || !executors.has(config.executor)) continue;
      const owner = {
        project: name,
        owner: `${name}:${target}`,
        executor: config.executor,
      };
      const paths = new Set<string>();
      for (const output of config.outputs ?? []) {
        const match = /^\{(workspaceRoot|projectRoot)\}\/(.+)$/.exec(output);
        if (!match) continue;
        const [, base, declaration] = match;
        // These generators append a suffix for Nx to capture literal directory contents.
        const pattern = directoryOutputExecutors.has(config.executor)
          ? declaration.replace(/\/\*\*\/\*$/, '')
          : declaration;
        const decoded = pattern
          .replace(/^\.\//, '')
          .replace(/\[([[\]{}()*?])\]/g, '$1')
          .replace(/^\{!\}/, '!');
        const escaped = escapeOutputPath(decoded);
        // A project-root-relative declaration is already anchored by Nx.
        if (
          escaped !== pattern &&
          (base !== 'projectRoot' || escaped.replace(/^\.\//, '') !== pattern)
        )
          continue;
        const path =
          base === 'workspaceRoot' ? decoded : project.root + '/' + decoded;
        const label = `${owner.owner} output`;
        try {
          paths.add(relativePath(path, label));
        } catch (cause) {
          if (!onInvalid) throw cause;
          onInvalid(owner, cause);
          // Nx can resolve a parent segment inside the workspace. Keep that
          // path reserved even when its owner cannot safely use the target.
          const normalized = posix.normalize(path);
          try {
            paths.add(relativePath(normalized, label));
          } catch {
            // There is no supported workspace-relative path to reserve.
          }
        }
      }
      for (const path of paths) outputs.push({ ...owner, path });
    }
  }
  return outputs;
}

export function otherCodegenOutputs(
  projects: Record<string, ProjectConfiguration>,
) {
  return declaredOutputs(projects, undefined, directoryOutputExecutors);
}

export function shadowedAsyncApiOutput(
  workspaceRoot: string,
  name: string,
  project: ProjectConfiguration,
): ContractOutput | undefined {
  if (
    project.metadata?.asyncapiCodegen !== true ||
    Object.values(project.targets ?? {}).some(
      ({ executor }) => executor === '@hao-nx-toolkit/asyncapi:codegen',
    )
  )
    return;

  const manifest = posix.join(project.root, 'asyncapi.codegen.json');
  const config = readJsonFile<{ outputDirectory?: unknown }>(
    safePath(workspaceRoot, manifest),
  );
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error(`Repair the AsyncAPI codegen manifest "${manifest}".`);
  }
  const { outputDirectory = 'generated' } = config;
  const directory = relativePath(
    outputDirectory,
    manifest + ' outputDirectory',
  );
  const path = posix.join(project.root, directory);
  safePath(workspaceRoot, path);
  return { path, project: name, owner: manifest };
}

export function isPeerCodegenOutput({ executor }: DeclaredOutput) {
  return directoryOutputExecutors.has(executor);
}

function assertNoOutputOverlap(
  path: string,
  label: string,
  name: string,
  outputs: ContractOutput[],
) {
  if (path === '.') return;
  for (const output of outputs) {
    if (
      output.project !== name &&
      (output.path === '.' || overlaps(path, output.path))
    ) {
      throw new Error(
        `${label} "${path}" overlaps output "${output.path}" from "${output.owner}".`,
      );
    }
  }
}

export function validateNewProjectRoot(
  root: string,
  name: string,
  peers: Record<string, ProjectConfiguration>,
  treeOutputs: ContractOutput[],
) {
  assertNoOutputOverlap(root, 'Protobuf project root', name, [
    ...declaredOutputs(peers),
    ...treeOutputs,
  ]);
}

export function validateBundles(
  workspaceRoot: string,
  projects: Record<string, ProjectConfiguration>,
  treeOutputs: ContractOutput[] = [],
  declared = declaredOutputs(projects),
) {
  const roots = Object.values(projects).map(({ root }) =>
    posix.normalize(root).replace(/\/$/, ''),
  );
  const images = new Map<string, string>();
  const outputs = [...declared, ...treeOutputs];
  for (const [name, project] of Object.entries(projects)) {
    if (
      project.metadata?.protobuf?.config === 'buf.yaml' ||
      project.metadata?.protobufCodegen === true
    ) {
      assertNoOutputOverlap(
        project.root,
        'Protobuf project root',
        name,
        outputs,
      );
    }
    for (const [target, config] of Object.entries(project.targets ?? {})) {
      if (config.executor === protobufPlugin + ':check-deletions')
        assertGovernanceTarget(`${name}:${target}`, config);
    }
    if (
      project.metadata?.protobuf?.config !== 'buf.yaml' ||
      typeof project.metadata.protobufModule !== 'string'
    )
      continue;
    const targets = Object.entries(project.targets ?? {});
    for (const [target, config] of targets) {
      if (!config.executor?.startsWith(protobufPlugin + ':')) continue;
      const executor = config.executor.slice(protobufPlugin.length + 1);
      if (config.continuous) {
        throw new Error(`${name}:${target} must remain non-continuous.`);
      }
      if (isCachedContractExecutor(executor) && config.cache === true) {
        assertContractInputs(config.inputs, project.root, `${name}:${target}`);
      }
      if (executor === 'format' && config.cache === true) {
        throw new Error(`${name}:${target} must remain uncached.`);
      }
    }

    const bundles = targets.filter(
      ([, target]) => target.executor === protobufBundleExecutor,
    );
    const lints = targets.filter(
      ([, target]) => target.executor === '@hao-nx-toolkit/protobuf:lint',
    );
    if (bundles.length !== 1 || lints.length !== 1)
      throw new Error(
        `${name} must retain its inferred Protobuf bundle and lint tasks. Check target overrides and plugin target names.`,
      );
    const [[target, bundle]] = bundles;
    const [[lint]] = lints;
    const label = `${name}:${target}`;
    if (!bundle.dependsOn?.some((dependency) => dependency === lint)) {
      throw new Error(
        `${label} must depend on "${lint}". Remove the dependsOn override.`,
      );
    }
    const path = bundleOutput(bundle, label);
    safePath(workspaceRoot, path);
    assertNoOutputOverlap(path, label + ' output', name, outputs);
    for (const root of roots) {
      if (
        root !== '.' &&
        (path === root ||
          path.startsWith(root + '/') ||
          root.startsWith(path + '/'))
      ) {
        throw new Error(
          `${label} output "${path}" overlaps project root "${root}". Set bundleDirectory outside existing projects.`,
        );
      }
    }
    for (const [other, owner] of images) {
      if (
        other === path ||
        path.startsWith(other + '/') ||
        other.startsWith(path + '/')
      ) {
        throw new Error(
          `${label} output "${path}" overlaps the image from "${owner}".`,
        );
      }
    }
    images.set(path, label);
    const comparisons = targets.filter(
      ([, config]) => config.executor === '@hao-nx-toolkit/protobuf:breaking',
    );
    if (comparisons.length !== 1 || comparisons[0][1].cache !== false) {
      throw new Error(
        `${name} must retain its uncached Protobuf breaking target (breaking must be uncached).`,
      );
    }
    if (!comparisons[0][1].dependsOn?.includes(target)) {
      throw new Error(
        `${name}:${comparisons[0][0]} breaking target must depend on "${target}".`,
      );
    }
  }
}
