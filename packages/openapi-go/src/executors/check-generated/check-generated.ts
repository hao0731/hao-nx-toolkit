import type { PromiseExecutor } from '@nx/devkit';
import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { readOpenApiGoPluginOptions } from '../../config/plugin';
import type { CodegenExecutorSchema } from '../codegen/schema';
import { withStagedGeneration } from '../codegen/stage';

const runGit = promisify(execFile);

async function isUntracked(
  workspaceRoot: string,
  outputFile: string,
): Promise<boolean> {
  const path = relative(workspaceRoot, outputFile).split(sep).join('/');
  const gitOptions = {
    cwd: workspaceRoot,
    env: { ...process.env, LC_ALL: 'C' },
  };
  try {
    const inside = await runGit(
      'git',
      ['rev-parse', '--is-inside-work-tree'],
      gitOptions,
    );
    if (inside.stdout.trim() !== 'true') return false;
    const { stdout } = await runGit(
      'git',
      ['--literal-pathspecs', 'ls-files', '--cached', '-z', '--', path],
      gitOptions,
    );
    return !stdout.split('\0').includes(path);
  } catch (cause) {
    const error = cause as { code?: string | number; stderr?: string };
    if (
      error.code === 'ENOENT' ||
      (error.code === 128 && error.stderr?.includes('not a git repository'))
    )
      return false;
    throw new Error(`Cannot check Git tracking for generated file "${path}".`, {
      cause,
    });
  }
}

async function readOutputFiles(
  directory: string,
): Promise<Map<string, boolean>> {
  const files = new Map<string, boolean>();
  async function visit(subdirectory: string) {
    const entries = await readdir(join(directory, subdirectory), {
      withFileTypes: true,
    }).catch((error: NodeJS.ErrnoException) => {
      if (subdirectory || error.code !== 'ENOENT') throw error;
      return [];
    });
    for (const entry of entries) {
      const relative = subdirectory + entry.name;
      if (entry.isDirectory()) await visit(relative + '/');
      else files.set(relative, entry.isFile());
    }
  }
  await visit('');
  return files;
}

const checkGenerated: PromiseExecutor<CodegenExecutorSchema> = (
  options,
  context,
) => {
  const project = context.projectName ?? '';
  const { codegenTargetName } = readOpenApiGoPluginOptions(
    context.nxJsonConfiguration,
  );
  const target =
    context.projectGraph.nodes[project]?.data.targets?.[codegenTargetName];
  const override = context.configurationName;
  const configuration =
    override && target?.configurations?.[override]
      ? override
      : target?.defaultConfiguration;
  const explicitTool =
    options.binary !== undefined || options.goTool !== undefined;
  const toolOptions = explicitTool
    ? options
    : {
        ...target?.options,
        ...target?.configurations?.[configuration ?? ''],
      };
  const repair = [project, codegenTargetName, configuration]
    .filter(Boolean)
    .join(':');

  return withStagedGeneration(
    toolOptions,
    context,
    async ({ stagedFile, outputDirectory, outputFile, relativeFile }) => {
      const path = relativeFile.split(sep).join('/');
      const files = await readOutputFiles(outputDirectory);
      const differences: string[] = [];
      if (!files.has(path)) {
        differences.push(`Missing: ${JSON.stringify(path)}`);
      } else if (
        !files.get(path) ||
        !(await readFile(outputFile)).equals(await readFile(stagedFile))
      ) {
        differences.push(`Modified: ${JSON.stringify(path)}`);
      }

      const untracked =
        files.get(path) && (await isUntracked(context.root, outputFile));
      if (untracked) differences.push(`Untracked: ${JSON.stringify(path)}`);

      const unexpected = [...files.keys()]
        .filter((file) => file !== path)
        .sort();
      for (const file of unexpected)
        differences.push(`Unexpected: ${JSON.stringify(file)}`);
      if (differences.length === 0) return { success: true };

      console.error(
        [
          `OpenAPI Go output for "${context.projectName}" differs from freshly generated output.`,
          ...differences,
          ...(unexpected.length
            ? [
                'Move any unmanaged files out of the generated output directory.',
              ]
            : []),
          ...(untracked
            ? [
                `Use git add to stage ${JSON.stringify(relative(context.root, outputFile).split(sep).join('/'))}.`,
              ]
            : []),
          `Run nx run ${repair}${explicitTool ? ' with the same tool options' : ''}, then commit the generated changes.`,
        ].join('\n'),
      );
      return { success: false };
    },
  );
};

export default checkGenerated;
