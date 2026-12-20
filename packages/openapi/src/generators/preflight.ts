import {
  createProjectFileMapUsingProjectGraph,
  type ProjectConfiguration,
  type ProjectGraph,
  type Tree,
} from '@nx/devkit';
import { existsSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parseOpenApiContractMetadata, resolveWorkspacePath } from '../config';
import {
  bundleLocations,
  rejectBundleSourceOverlap,
  rejectDeclaredBundleInputOverlap,
  rejectExistingOutputOverlap,
} from '../config/bundle-output';
import {
  checkSourceOwner,
  checkTrackedSourcePath,
  visitContractSources,
} from '../config/contract-sources';
import { escapeNxOutputPath } from '../config/nx-output';
import { requireCoreTaskOrder } from '../config/task-order';
import {
  resolveOpenApiBundle,
  type ResolvedOpenApiPluginOptions,
} from '../devkit';
import { openApiBundleExecutor } from '../devkit/contract';
import { assertGeneratorFilesVisible } from '../devkit/generator-files';

export async function validateContractBundle(
  tree: Tree,
  options: ResolvedOpenApiPluginOptions,
  projects: Map<string, ProjectConfiguration>,
  graph: ProjectGraph | undefined,
  name: string,
  proposed: ProjectConfiguration,
  proposedFiles: Iterable<string>,
  {
    proposedSourcesAreKnown = false,
    plannedSources = new Map<string, string>(),
  } = {},
): Promise<void> {
  requireCoreTaskOrder(proposed, name, options, true);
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
  const ownBundle = bundles.find(({ task }) => task.startsWith(name + ':'));
  const files = [...proposedFiles];
  assertGeneratorFilesVisible(tree, files);
  if (ownBundle) {
    rejectExistingOutputOverlap(
      tree.root,
      projects,
      ownBundle,
      proposed.root,
      files,
    );
  }
  const resolvePath = (file: string, source: string) =>
    workspaceExists
      ? resolveWorkspacePath(tree.root, file, `${source} input`)
      : join(tree.root, file);
  for (const file of files) {
    rejectBundleSourceOverlap(
      bundles,
      file,
      resolvePath(file, file),
      'proposed',
    );
  }

  const owners = new Map<string, string>();
  const canonicalWorkspace = workspaceExists
    ? realpathSync(tree.root)
    : undefined;
  if (graph && canonicalWorkspace) {
    const fileMap = await createProjectFileMapUsingProjectGraph({
      ...graph,
      nodes: Object.fromEntries(
        Array.from(candidates, ([name, data]) => [
          name,
          {
            name,
            data: { ...data, name },
            type: graph.nodes[name]?.type ?? 'lib',
          },
        ]),
      ),
    });
    for (const [owner, files] of Object.entries(fileMap)) {
      for (const { file } of files) owners.set(file, owner);
    }
  }
  const ownerByRoot = new Map(
    Array.from(candidates, ([key, { root }]) => [root, key]),
  );
  function findProspectiveOwner(file: string): string | undefined {
    for (let parent = posix.dirname(file); ; parent = posix.dirname(parent)) {
      const owner = ownerByRoot.get(parent);
      if (owner || parent === '.') return owner;
    }
  }

  for (const [key, project] of managed) {
    if (key === name && proposedSourcesAreKnown) continue;
    const source = `Project "${key}"`;
    const allowedProjects = new Set([
      key,
      ...(project.implicitDependencies ?? []),
    ]);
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
        const planned = plannedSources.has(file);
        if (!planned && !tree.isFile(file)) {
          throw new Error(
            `${from}: OpenAPI input "${file}" must be an existing file. Restore the file or update its reference.`,
          );
        }
        const diskFile = !!canonicalWorkspace && existsSync(path);
        const owner =
          planned || !graph || !diskFile
            ? findProspectiveOwner(file)
            : owners.get(file);
        checkSourceOwner(file, from, owner, key, allowedProjects);
        if (!planned && canonicalWorkspace && diskFile) {
          checkTrackedSourcePath(file, from, path, canonicalWorkspace);
        }
        return path;
      },
      (plugin) => Object.hasOwn(graph?.externalNodes ?? {}, 'npm:' + plugin),
      {
        read: (file) => {
          const contents = plannedSources.get(file) ?? tree.read(file, 'utf8');
          if (contents === null) {
            throw new Error(
              `OpenAPI input "${file}" disappeared during validation.`,
            );
          }
          return contents;
        },
        exists: (file) => tree.isFile(file),
      },
    );
  }
}
