import type { ProjectConfiguration, ProjectGraph, Tree } from '@nx/devkit';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseOpenApiContractMetadata, resolveWorkspacePath } from '../config';
import {
  bundleLocations,
  rejectBundleSourceOverlap,
  rejectDeclaredBundleInputOverlap,
} from '../config/bundle-output';
import { visitContractSources } from '../config/contract-sources';
import { escapeNxOutputPath } from '../config/nx-output';
import { resolveOpenApiBundle, type OpenApiPluginOptions } from '../devkit';
import { openApiBundleExecutor } from '../devkit/contract';

export function validateContractBundle(
  tree: Tree,
  options: OpenApiPluginOptions,
  projects: Map<string, ProjectConfiguration>,
  graph: ProjectGraph | undefined,
  name: string,
  proposed: ProjectConfiguration,
  proposedFiles: Iterable<string>,
  proposedSourcesAreKnown = false,
): void {
  const workspaceExists = existsSync(tree.root);
  const candidates = new Map(projects);
  candidates.set(name, proposed);
  const managed = new Map<string, ProjectConfiguration>();
  for (const [key, project] of candidates) {
    if (!project.metadata?.openapi) continue;
    const bundleTargets = Object.values(project.targets ?? {}).filter(
      ({ executor }) => executor === openApiBundleExecutor,
    );
    if (key !== name && graph?.nodes[key] && bundleTargets.length === 0) {
      continue;
    }

    const bundle = resolveOpenApiBundle(key, options);
    managed.set(
      key,
      bundleTargets.length > 1 || bundleTargets[0]?.outputs !== undefined
        ? project
        : {
            ...project,
            targets: {
              [bundle.target]: {
                executor: openApiBundleExecutor,
                outputs: project.targets?.[bundle.target]?.outputs ?? [
                  `{workspaceRoot}/${escapeNxOutputPath(bundle.output)}`,
                ],
              },
            },
          },
    );
  }
  const bundles = bundleLocations(tree.root, Object.fromEntries(managed));
  const resolvePath = (file: string, source: string) =>
    workspaceExists
      ? resolveWorkspacePath(tree.root, file, `${source} input`)
      : join(tree.root, file);
  for (const file of proposedFiles) {
    rejectBundleSourceOverlap(
      bundles,
      file,
      resolvePath(file, file),
      'proposed',
    );
  }

  for (const [key, project] of managed) {
    if (key === name && proposedSourcesAreKnown) continue;
    const source = `Project "${key}"`;
    const metadata = parseOpenApiContractMetadata(
      project.metadata?.openapi,
      source,
    );
    rejectDeclaredBundleInputOverlap(
      bundles,
      tree.root,
      project.root,
      metadata.additionalInputs,
      source,
    );
    visitContractSources(
      tree.root,
      project.root,
      metadata,
      (file, from, kind) => {
        const path = resolvePath(file, from);
        rejectBundleSourceOverlap(bundles, file, path, kind);
        return path;
      },
      (plugin) => Object.hasOwn(graph?.externalNodes ?? {}, 'npm:' + plugin),
      {
        read: (file) => tree.read(file, 'utf8') ?? '',
        exists: (file) => tree.isFile(file),
      },
    );
  }
}
