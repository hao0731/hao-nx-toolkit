import { logger, workspaceRoot, type CustomHasher } from '@nx/devkit';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  assertNoOutputSymlinks,
  readGeneratedProject,
} from '../../config/project';
import { assertCacheableOutput } from './publish';
import { resolveOapiCodegen } from '../../tools/oapi-codegen';
import type { CodegenExecutorSchema } from './schema';

// The Nx 23/24 executor hasher receives the effective target and command-line
// overrides. A graph hook cannot know which binary this invocation will select.
const hashCodegen: CustomHasher = async (task, context) => {
  const { project, target, configuration } = task.target;
  const node = context.projectGraph.nodes[project];
  const definition = node.data.targets?.[target];
  const options: CodegenExecutorSchema = {
    ...definition?.options,
    ...(configuration ? definition?.configurations?.[configuration] : {}),
    ...task.overrides,
  };
  const env =
    (context as typeof context & { env?: NodeJS.ProcessEnv }).env ??
    process.env;
  // This guard runs before Nx can restore the whole directory from cache.
  if (
    (task.cache ?? definition?.cache) &&
    process.env.NX_SKIP_NX_CACHE !== 'true'
  ) {
    const { outputDirectory } = readGeneratedProject(
      workspaceRoot,
      node.data.root,
    );
    assertNoOutputSymlinks(workspaceRoot, outputDirectory);
    await assertCacheableOutput(join(workspaceRoot, outputDirectory), task.id);
  }
  const hash = await context.hasher.hashTask(task, context.taskGraph, env);
  let identity: string;
  try {
    identity = resolveOapiCodegen({
      ...options,
      cwd: join(workspaceRoot, node.data.root),
      workspaceRoot,
      env,
    }).identity;
  } catch (cause) {
    logger.warn(
      `Cache reuse disabled for "${task.id}". Could not identify oapi-codegen. ${(cause as Error).message}`,
    );
    identity = randomUUID();
  }
  return {
    ...hash,
    value: createHash('sha256')
      .update(
        JSON.stringify(['validated-generated-output', hash.value, identity]),
      )
      .digest('hex'),
  };
};

export default hashCodegen;
