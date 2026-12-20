import type { ExecutorContext } from '@nx/devkit';
import {
  resolveOpenApiContract,
  resolveWorkspacePath,
} from '@hao-nx-toolkit/openapi/devkit';
import { execFile, spawn } from 'node:child_process';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { isAbsolute, join, relative, sep } from 'node:path';
import {
  assertNoOutputSymlinks,
  assertOutputOwnership,
  readGeneratedProject,
} from '../../config/project';
import { resolveOapiCodegen } from '../../tools/oapi-codegen';
import { parse } from 'yaml';
import { goPackageName } from './go-source';
import type { CodegenExecutorSchema } from './schema';

const runGofmt = promisify(execFile);

async function validateBundle(
  file: string,
  project: string,
  target: string,
): Promise<void> {
  const label = `Contract bundle "${file}" for "${project}"`;
  let document: unknown;
  try {
    document = parse(await readFile(file, 'utf8'));
  } catch (cause) {
    throw new Error(
      `Cannot read ${label}. Run nx run ${project}:${target} and fix any errors.`,
      { cause },
    );
  }
  if (
    !document ||
    typeof document !== 'object' ||
    !('openapi' in document) ||
    typeof document.openapi !== 'string' ||
    !/^3\.0\.\d+$/.test(document.openapi)
  ) {
    throw new Error(`${label} must use OpenAPI 3.0.x.`);
  }
  const pending: unknown[] = [document];
  const seen = new Set<object>();
  while (pending.length > 0) {
    const entry = pending.pop();
    if (entry === null || typeof entry !== 'object' || seen.has(entry))
      continue;
    seen.add(entry);
    if (
      '$ref' in entry &&
      typeof entry.$ref === 'string' &&
      !entry.$ref.startsWith('#')
    ) {
      throw new Error(
        `${label} contains external reference "${entry.$ref}". Rebuild a self-contained bundle before codegen.`,
      );
    }
    for (const value of Object.values(entry)) pending.push(value);
  }
}

export interface StagedGeneration {
  stagedFile: string;
  outputFile: string;
  outputDirectory: string;
  relativeFile: string;
}

export async function withStagedGeneration<T>(
  options: CodegenExecutorSchema,
  context: ExecutorContext,
  consume: (generation: StagedGeneration) => Promise<T>,
): Promise<T> {
  const name = context.projectName;
  if (!name || !Object.hasOwn(context.projectGraph.nodes, name)) {
    throw new Error('OpenAPI Go codegen requires a generated project.');
  }
  const settings = readGeneratedProject(
    context.root,
    context.projectGraph.nodes[name].data.root,
  );
  assertOutputOwnership(
    context.root,
    name,
    settings.outputDirectory,
    Object.values(context.projectGraph.nodes).map((node) => ({
      name: node.name,
      root: node.data.root,
    })),
  );
  assertNoOutputSymlinks(context.root, settings.outputFile);
  const contract = resolveOpenApiContract(
    context.projectGraph,
    settings.manifest.contract,
  );
  const bundle = resolveWorkspacePath(
    context.root,
    contract.bundle.output,
    'Contract bundle',
  );
  const outputDirectory = resolveWorkspacePath(
    context.root,
    settings.outputDirectory,
    'Go output directory',
  );
  const outputFile = resolveWorkspacePath(
    context.root,
    settings.outputFile,
    'Go output file',
  );
  const bundleRelativeToOutput = relative(
    outputDirectory.toLowerCase(),
    bundle.toLowerCase(),
  );
  if (
    !bundleRelativeToOutput ||
    (!isAbsolute(bundleRelativeToOutput) &&
      bundleRelativeToOutput !== '..' &&
      !bundleRelativeToOutput.startsWith('..' + sep))
  ) {
    throw new Error(
      `Go output directory "${settings.outputDirectory}" overlaps the contract bundle "${contract.bundle.output}".`,
    );
  }
  await validateBundle(bundle, contract.name, contract.bundle.target);
  const relativeFile = relative(outputDirectory, outputFile);
  const tool = resolveOapiCodegen({
    ...options,
    cwd: settings.projectDirectory,
    workspaceRoot: context.root,
  });
  const staging = await mkdtemp(join(tmpdir(), 'openapi-go-stage-'));
  try {
    const stagedFile = join(staging, 'generated.go');
    const config = join(staging, 'oapi-codegen.json');
    await writeFile(
      config,
      JSON.stringify({ ...settings.nativeConfig, output: stagedFile }),
    );
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        tool.command,
        [...tool.args, '-config', config, bundle],
        {
          cwd: tool.cwd,
          env: tool.env,
          stdio: 'inherit',
          windowsHide: true,
        },
      );
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (code === 0) resolve();
        else
          reject(
            new Error(
              `oapi-codegen failed for "${name}" (${signal ? `signal ${signal}` : `exit code ${code}`}).`,
            ),
          );
      });
    });
    const produced = await lstat(stagedFile).catch(() => undefined);
    const source = produced?.isFile() ? await readFile(stagedFile, 'utf8') : '';
    const packageName = goPackageName(source);
    if (!packageName || packageName !== settings.nativeConfig.package) {
      throw new Error(
        `oapi-codegen did not produce a Go file for package "${settings.nativeConfig.package}" in project "${name}".`,
      );
    }
    try {
      await runGofmt('gofmt', ['-l', stagedFile], {
        cwd: tool.cwd,
        env: tool.env,
        windowsHide: true,
      });
    } catch (cause) {
      const error = cause as NodeJS.ErrnoException & { stderr?: string };
      if (error.code === 'ENOENT') {
        throw new Error(
          'Install Go and add gofmt to PATH to validate generated Go output.',
          { cause },
        );
      }
      throw new Error(
        `gofmt reported invalid Go syntax for project "${name}". ${error.stderr?.trim() ?? error.message}`,
        { cause },
      );
    }
    return await consume({
      stagedFile,
      outputFile,
      outputDirectory,
      relativeFile,
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
