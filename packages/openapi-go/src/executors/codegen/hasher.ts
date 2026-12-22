import { logger, workspaceRoot, type CustomHasher } from '@nx/devkit';
import {
  readOpenApiContractSources,
  resolveOpenApiContract,
} from '@hao-nx-toolkit/openapi/devkit';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import {
  assertNoBundleOutputOverlap,
  assertNoOutputSymlinks,
  assertOutputOwnership,
  readGeneratedProject,
} from '../../config/project';
import { readOpenApiGoPluginOptions } from '../../config/plugin';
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
  const { config, manifest, outputDirectory, templateFiles } =
    readGeneratedProject(workspaceRoot, node.data.root);
  assertOutputOwnership(
    workspaceRoot,
    project,
    outputDirectory,
    Object.entries(context.projectGraph.nodes).map(([name, { data }]) => ({
      ...data,
      name,
    })),
    true,
  );
  const { onGraphError } = readOpenApiGoPluginOptions(
    context.nxJsonConfiguration,
    { allowUnregistered: true },
  );
  if (onGraphError === 'report') {
    resolveOpenApiContract(context.projectGraph, manifest.contract);
    assertNoBundleOutputOverlap(
      workspaceRoot,
      outputDirectory,
      context.projectGraph,
      {
        reportForContract: manifest.contract,
      },
    );
  }
  const entryFiles =
    manifest.source === 'entry'
      ? readOpenApiContractSources(
          workspaceRoot,
          context.projectGraph,
          resolveOpenApiContract(context.projectGraph, manifest.contract),
        ).files
      : [];
  // This guard runs before Nx can restore the whole directory from cache.
  if (
    (task.cache ?? definition?.cache) &&
    process.env.NX_SKIP_NX_CACHE !== 'true'
  ) {
    assertNoOutputSymlinks(workspaceRoot, outputDirectory);
    await assertCacheableOutput(join(workspaceRoot, outputDirectory), task.id);
  }
  const hash = await context.hasher.hashTask(task, context.taskGraph, env);
  // Nx retains its dependency-output and package hashing. Read the current
  // generator sources as well so an unchanged Nx file snapshot cannot mask edits.
  const sources = new Set([
    posix.join(node.data.root, 'openapi-go.json'),
    config,
    ...templateFiles,
    ...entryFiles,
  ]);
  const sourceHash = createHash('sha256');
  for (const path of [...sources].sort()) {
    const contents = await readFile(join(workspaceRoot, path));
    sourceHash.update(JSON.stringify([path, contents.length])).update(contents);
  }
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
        JSON.stringify([
          'go-codegen-with-source-digest',
          hash.value,
          identity,
          sourceHash.digest('hex'),
        ]),
      )
      .digest('hex'),
  };
};

export default hashCodegen;
