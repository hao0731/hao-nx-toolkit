import type { TargetDependencyConfig } from '@nx/devkit';
import { posix } from 'node:path';
import type { OpenApiContractDescriptor } from './contract';

export function createBundleDependency(
  descriptor: Pick<OpenApiContractDescriptor, 'name' | 'bundle'>,
): TargetDependencyConfig {
  return {
    projects: [descriptor.name],
    target: descriptor.bundle.target,
    params: 'ignore',
  };
}

export function createBundleInput(
  descriptor: Pick<OpenApiContractDescriptor, 'bundle'>,
): { dependentTasksOutputFiles: string } {
  const fileName = posix.basename(descriptor.bundle.output);
  const literal = fileName.replace(/[[\]{}*?]/g, '[$&]');
  return { dependentTasksOutputFiles: `**/${literal}` };
}
