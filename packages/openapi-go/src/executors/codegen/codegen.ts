import type { PromiseExecutor } from '@nx/devkit';
import { publishGeneration } from './publish';
import type { CodegenExecutorSchema } from './schema';
import { withStagedGeneration } from './stage';

const codegen: PromiseExecutor<CodegenExecutorSchema> = async (
  options,
  context,
) =>
  withStagedGeneration(options, context, async (generation) => {
    await publishGeneration(generation);
    return { success: true };
  });

export default codegen;
