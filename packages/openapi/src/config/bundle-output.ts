import type { ProjectConfiguration, ProjectGraph } from '@nx/devkit';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, posix, relative, sep } from 'node:path';
import { minimatch } from 'minimatch';
import { resolveOpenApiContract } from '../devkit';
import { openApiBundleExecutor } from '../devkit/contract';
import { additionalInputFilesets } from './contract-sources';
import { resolveWorkspacePath } from './paths';

function canonicalLocation(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) {
      throw error;
    }
    return join(canonicalLocation(parent), basename(path));
  }
}

function pathsOverlap(first: string, second: string): boolean {
  // Account for case-insensitive filesystems.
  const a = first.toLowerCase();
  const b = second.toLowerCase();
  return a === b || a.startsWith(b + sep) || b.startsWith(a + sep);
}

interface BundleLocation {
  task: string;
  output: string;
  path: string;
}

export function bundleLocations(
  workspaceRoot: string,
  projects: Record<string, ProjectConfiguration>,
): BundleLocation[] {
  const graph: ProjectGraph = {
    nodes: Object.fromEntries(
      Object.entries(projects)
        .filter(([, data]) =>
          Object.values(data.targets ?? {}).some(
            ({ executor }) => executor === openApiBundleExecutor,
          ),
        )
        .map(([name, data]) => [name, { name, type: 'lib', data }]),
    ),
    dependencies: {},
  };
  const bundles: BundleLocation[] = [];
  const workspaceExists = existsSync(workspaceRoot);
  for (const name of Object.keys(graph.nodes)) {
    const {
      bundle: { target, output },
    } = resolveOpenApiContract(graph, name);
    const task = `${name}:${target}`;
    // An Nx generator can receive a workspace tree with a virtual root.
    const path = canonicalLocation(
      workspaceExists
        ? resolveWorkspacePath(workspaceRoot, output, `${task} bundle output`)
        : join(workspaceRoot, output),
    );
    const other = bundles.find((bundle) => pathsOverlap(bundle.path, path));
    if (other) {
      throw new Error(
        `${other.task} bundle output "${other.output}" overlaps the bundle output for "${task}". Choose a separate bundleDirectory in nx.json or adjust the target output.`,
      );
    }
    bundles.push({ task, output, path });
  }
  return bundles;
}

export function rejectBundleSourceOverlap(
  bundles: BundleLocation[],
  file: string,
  path: string,
  label: string,
): void {
  const location = canonicalLocation(path);
  const collision = bundles.find(({ path }) => pathsOverlap(path, location));
  if (collision) {
    throw new Error(
      `${collision.task} bundle output "${collision.output}" overlaps the ${label} OpenAPI input "${file}". Choose a separate bundleDirectory in nx.json or relocate the input.`,
    );
  }
}

export function rejectDeclaredBundleInputOverlap(
  bundles: BundleLocation[],
  workspaceRoot: string,
  projectRoot: string,
  additional: string[],
  source: string,
): void {
  if (!additional.length) return;
  const canonicalRoot = canonicalLocation(workspaceRoot);
  for (const fileset of additionalInputFilesets(additional, source)) {
    const workspacePattern = fileset.startsWith('{projectRoot}/')
      ? posix.join(projectRoot, fileset.slice('{projectRoot}/'.length))
      : fileset.slice('{workspaceRoot}/'.length);
    const matches = (file: string) =>
      minimatch(file, workspacePattern, { dot: true, nocase: true });
    for (const bundle of bundles) {
      const canonicalOutput = relative(canonicalRoot, bundle.path)
        .split(sep)
        .join('/');
      if (matches(bundle.output) || matches(canonicalOutput)) {
        throw new Error(
          `${bundle.task} bundle output "${bundle.output}" overlaps ${source} metadata.openapi.additionalInputs fileset "${fileset}". Choose a separate bundleDirectory in nx.json or relocate the input.`,
        );
      }
    }
  }
}
