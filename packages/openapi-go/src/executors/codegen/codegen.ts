import type { PromiseExecutor } from '@nx/devkit';
import { publishGeneration } from './publish';
import type { CodegenExecutorSchema } from './schema';
import { withStagedGeneration } from './stage';

const codegen: PromiseExecutor<CodegenExecutorSchema> = async (
  options,
  context,
) =>
  withStagedGeneration(options, context, async (generation) => {
    const { projectName = '', targetName = '' } = context;
    const target =
      context.projectGraph.nodes[projectName]?.data.targets?.[targetName];
    const cacheTask =
      target?.cache && process.env.NX_SKIP_NX_CACHE !== 'true'
        ? `${projectName}:${targetName}`
        : undefined;
    await publishGeneration(generation, cacheTask);
    return { success: true };
  });

export default codegen;
