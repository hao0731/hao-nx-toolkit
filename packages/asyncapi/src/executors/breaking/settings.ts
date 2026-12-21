import type { ExecutorContext } from '@nx/devkit';
import { parseAsyncApiPluginOptions } from '../../config/plugin';
import { workspaceRegistration } from '../../baseline/inventory';

export function asyncApiBreakingDefaults(context: ExecutorContext): unknown[] {
  const registration = workspaceRegistration(context.root);
  const project = context.projectGraph.nodes[context.projectName ?? '']?.data;
  return [
    typeof registration === 'object'
      ? parseAsyncApiPluginOptions(registration.options).breaking
      : undefined,
    project?.metadata?.asyncapiBreaking,
  ];
}
