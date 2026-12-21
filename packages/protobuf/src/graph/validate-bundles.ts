import type { ProjectConfiguration } from '@nx/devkit';
import {
  assertContractInputs,
  isCachedContractExecutor,
  protobufPlugin,
} from '../config/contract-inputs';
import { posix } from 'node:path';
import { bundleOutput, protobufBundleExecutor } from '../devkit/contract';
import { safePath } from '../executors/contract';

export function validateBundles(
  workspaceRoot: string,
  projects: Record<string, ProjectConfiguration>,
) {
  const roots = Object.values(projects).map(({ root }) =>
    posix.normalize(root).replace(/\/$/, ''),
  );
  const images = new Map<string, string>();
  for (const [name, project] of Object.entries(projects)) {
    for (const [target, config] of Object.entries(project.targets ?? {})) {
      if (
        config.executor === protobufPlugin + ':check-deletions' &&
        config.cache === true
      ) {
        throw new Error(`${name}:${target} must remain uncached.`);
      }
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
