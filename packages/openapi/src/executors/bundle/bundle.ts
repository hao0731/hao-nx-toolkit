import type { PromiseExecutor } from '@nx/devkit';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
} from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { parse } from 'yaml';
import {
  parseOpenApiContractMetadata,
  resolveWorkspacePath,
} from '../../config';
import { resolveOpenApiContract } from '../../devkit';
import { openApiBundleExecutor } from '../../devkit/contract';
import { runRedocly } from '../../tools/redocly';
import type { BundleExecutorSchema } from './schema';

async function canonicalLocation(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) {
      throw error;
    }
    return join(await canonicalLocation(parent), basename(path));
  }
}

function pathsOverlap(first: string, second: string): boolean {
  // Output paths also need to be safe on case-insensitive filesystems.
  const a = first.toLowerCase();
  const b = second.toLowerCase();
  return a === b || a.startsWith(b + sep) || b.startsWith(a + sep);
}

async function validateBundle(path: string, source: string): Promise<void> {
  try {
    if (!(await lstat(path)).isFile()) {
      throw new Error('Expected a regular bundle file.');
    }
    const text = await readFile(path, 'utf8');
    const document: unknown = /\.json$/i.test(path)
      ? JSON.parse(text)
      : parse(text);
    if (
      !document ||
      typeof document !== 'object' ||
      !('openapi' in document) ||
      typeof document.openapi !== 'string' ||
      !/^3\.\d+\.\d+$/.test(document.openapi)
    ) {
      throw new Error('Expected an OpenAPI 3 document.');
    }
  } catch (cause) {
    throw new Error(
      `Redocly did not produce a valid OpenAPI bundle for ${source}.`,
      { cause },
    );
  }
}

const bundle: PromiseExecutor<BundleExecutorSchema> = async (
  { dereferenced },
  context,
) => {
  const name = context.projectName;
  if (!name) throw new Error('OpenAPI bundle requires a project.');

  const descriptor = resolveOpenApiContract(context.projectGraph, name);
  const source = `Project "${name}"`;
  const cwd =
    descriptor.root === '.'
      ? context.root
      : resolveWorkspacePath(context.root, descriptor.root, `${source} root`);
  const { entry: entryPath, redoclyConfig } = parseOpenApiContractMetadata(
    context.projectGraph.nodes[name].data.metadata?.openapi,
    source,
  );
  const entry = resolveWorkspacePath(cwd, entryPath, `${source} entry`);
  const config = resolveWorkspacePath(
    cwd,
    redoclyConfig,
    `${source} Redocly config`,
  );
  const output = resolveWorkspacePath(
    context.root,
    descriptor.bundle.output,
    `${source} bundle output`,
  );
  const canonicalOutput = await canonicalLocation(output);
  for (const [label, input] of [
    ['entry', entry],
    ['Redocly config', config],
  ]) {
    if (pathsOverlap(canonicalOutput, await canonicalLocation(input))) {
      throw new Error(
        `${source} bundle output "${descriptor.bundle.output}" overlaps its ${label}. Choose a separate output path.`,
      );
    }
  }
  for (const other of Object.values(context.projectGraph.nodes)) {
    if (
      other.name === name ||
      !Object.values(other.data.targets ?? {}).some(
        (target) => target.executor === openApiBundleExecutor,
      )
    ) {
      continue;
    }
    const otherBundle = resolveOpenApiContract(
      context.projectGraph,
      other.name,
    ).bundle;
    const otherOutput = resolveWorkspacePath(
      context.root,
      otherBundle.output,
      `Project "${other.name}" bundle output`,
    );
    if (pathsOverlap(canonicalOutput, await canonicalLocation(otherOutput))) {
      throw new Error(
        `${source} bundle output "${descriptor.bundle.output}" overlaps the bundle output for project "${other.name}". Choose separate output paths.`,
      );
    }
  }

  const parent = dirname(output);

  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, '.openapi-bundle-'));
  const temporary = join(staging, basename(output));
  try {
    const args = ['bundle', entry, '--config', config, '--output', temporary];
    if (dereferenced) args.push('--dereferenced');
    const result = await runRedocly(context.root, cwd, args);
    if (result.code !== 0) {
      const status = result.signal
        ? `signal ${result.signal}`
        : `exit code ${result.code}`;
      console.error(`Redocly bundle failed for ${source} (${status}).`);
      return { success: false };
    }
    await validateBundle(temporary, source);
    await rename(temporary, output);
    return { success: true };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
};

export default bundle;
