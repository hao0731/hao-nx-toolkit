import type { TargetConfiguration } from '@nx/devkit';
import { posix } from 'node:path';
import { assertBundleOutputPath } from '../devkit/contract';
import { contractInputs, protobufPlugin } from './contract-inputs';
import { escapeOutputPath } from './nx-output';
import type { parseProtobufPluginOptions } from './plugin';

export function inferredContractTargets(
  root: string,
  name: string,
  options: ReturnType<typeof parseProtobufPluginOptions>,
): Record<string, TargetConfiguration & { executor: string }> {
  const outputPath = posix.join(options.bundleDirectory, name, 'schema.binpb');
  assertBundleOutputPath(outputPath);
  const inputs = contractInputs(root);
  return {
    [options.lintTargetName]: {
      executor: protobufPlugin + ':lint',
      cache: true,
      inputs,
      outputs: [],
    },
    [options.formatCheckTargetName]: {
      executor: protobufPlugin + ':format-check',
      cache: true,
      inputs,
      outputs: [],
    },
    [options.formatTargetName]: {
      executor: protobufPlugin + ':format',
      cache: false,
      outputs: [],
    },
    [options.breakingTargetName]: {
      executor: protobufPlugin + ':breaking',
      dependsOn: [options.bundleTargetName],
      cache: false,
      outputs: [],
    },
    [options.bundleTargetName]: {
      executor: protobufPlugin + ':bundle',
      dependsOn: [options.lintTargetName],
      cache: true,
      inputs,
      options: { outputPath },
      outputs: ['{workspaceRoot}/' + escapeOutputPath(outputPath)],
    },
  };
}
