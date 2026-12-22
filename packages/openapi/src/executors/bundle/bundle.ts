import type { PromiseExecutor } from '@nx/devkit';
import { lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { parse } from 'yaml';
import {
  parseOpenApiContractMetadata,
  resolveWorkspacePath,
} from '../../config';
import {
  bundleLocations,
  rejectBundleSourceOverlap,
  rejectDeclaredBundleInputOverlap,
} from '../../config/bundle-output';
import { visitContractSources } from '../../config/contract-sources';
import { readOpenApiPluginOptions, resolveOpenApiContract } from '../../devkit';
import {
  bundleOutputDiagnostic,
  diagnostic,
  participatesInBundleInputScan,
} from '../../diagnostics/graph';
import { runRedocly } from '../../tools/redocly';
import type { BundleExecutorSchema } from './schema';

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
  const projects = Object.values(context.projectGraph.nodes);
  const coreRegistered = context.nxJsonConfiguration.plugins?.some(
    (registration) =>
      (typeof registration === 'string'
        ? registration
        : registration.plugin) === '@hao-nx-toolkit/openapi',
  );
  const report =
    coreRegistered &&
    readOpenApiPluginOptions(context.nxJsonConfiguration).onGraphError ===
      'report';
  const locations = bundleLocations(
    context.root,
    Object.fromEntries(projects.map(({ name, data }) => [name, data])),
    report
      ? (owner, cause) => {
          if (owner === name) throw cause;
          // Ignore recoverable peer output failures during this write. The
          // locations still include any of the peer's concrete output claims.
          diagnostic(cause, owner, bundleOutputDiagnostic);
        }
      : undefined,
  );
  const bundles = report
    ? locations.filter(({ owner }) => owner === name)
    : locations;
  for (const project of projects) {
    if (!participatesInBundleInputScan(project.data)) continue;
    const label = `Project "${project.name}"`;
    const metadata = parseOpenApiContractMetadata(
      project.data.metadata?.openapi,
      label,
    );
    rejectDeclaredBundleInputOverlap(
      bundles,
      context.root,
      project.data.root,
      metadata.additionalInputs,
      label,
    );
    visitContractSources(
      context.root,
      project.data.root,
      metadata,
      (file, source, kind) => {
        const path = resolveWorkspacePath(
          context.root,
          file,
          `${source} input`,
        );
        rejectBundleSourceOverlap(bundles, file, path, kind);
        return path;
      },
      (plugin) =>
        Object.hasOwn(
          context.projectGraph.externalNodes ?? {},
          `npm:${plugin}`,
        ),
    );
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
