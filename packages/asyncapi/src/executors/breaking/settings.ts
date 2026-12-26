import type { ExecutorContext } from '@nx/devkit';
import { parseAsyncApiPluginOptions } from '../../config/plugin';
import { workspaceRegistration } from '../../baseline/inventory';
import type { BreakingDefaults } from './options';

export function asyncApiBreakingDefaults(
  context: ExecutorContext,
  name = context.projectName ?? '',
): BreakingDefaults[] {
  const registration = workspaceRegistration(context.root);
  const project = context.projectGraph.nodes[name]?.data;
  return [
    {
      value:
        typeof registration === 'object'
          ? parseAsyncApiPluginOptions(registration.options).breaking
          : undefined,
    },
    { value: project?.metadata?.asyncapiBreaking, root: project?.root },
    { value: project?.metadata?.asyncapi?.breaking, root: project?.root },
  ];
}
