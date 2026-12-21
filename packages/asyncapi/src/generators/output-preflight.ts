import {
  createProjectGraphAsync,
  readJson,
  workspaceRoot,
  type ProjectConfiguration,
  type ProjectGraph,
  type Tree,
} from '@nx/devkit';
import { existsSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { discoverContractFiles } from '../config/files';
import {
  assertBundleIsolation,
  foreignContractOutputs,
} from '../config/bundle-isolation';
import {
  codegenManifest,
  overlaps,
  parseGeneratedConfiguration,
  projectOutput,
} from '../config/generated';
import { parseAsyncApiContractMetadata } from '../config/metadata';
import {
  asyncapiPlugin,
  type ResolvedAsyncApiPluginOptions,
} from '../config/plugin';
import {
  resolveAsyncApiBundle,
  resolveAsyncApiContract,
} from '../devkit/contract';
import { checkLocation } from './paths';

export function isDiskWorkspace(tree: Tree): boolean {
  // A disk graph cannot reflect edits in a composed generator's Tree.
  return (
    tree.listChanges().length === 0 &&
    existsSync(join(tree.root, 'nx.json')) &&
    realpathSync(tree.root) === realpathSync(workspaceRoot)
  );
}

export function effectiveWorkspaceGraph(tree: Tree) {
  return isDiskWorkspace(tree) ? createProjectGraphAsync() : undefined;
}

export async function preflightBundle(
  tree: Tree,
  projects: ReadonlyMap<string, ProjectConfiguration>,
  name: string,
  root: string,
  options: ResolvedAsyncApiPluginOptions | undefined,
  sources?: Iterable<string>,
  adoption?: { graph: ProjectGraph | undefined },
) {
  const graph = adoption ? adoption.graph : await effectiveWorkspaceGraph(tree);
  const peers = graph
    ? new Map(Object.values(graph.nodes).map(({ name, data }) => [name, data]))
    : projects;
  if (sources && tree.exists(posix.join(root, codegenManifest))) {
    throw new Error(
      `Directory "${root}" already contains an AsyncAPI codegen manifest. Use separate projects for contracts and generated outputs.`,
    );
  }
  const ownInputs = Array.from(sources ?? []);
  const inputs = [...ownInputs];
  const roots = [root];
  const bundles = new Map<string, string>();
  const generated = new Map<string, string>();
  for (const [peer, project] of peers) {
    if (peer === name) {
      if (!adoption || root !== project.root)
        throw new Error(
          `Project "${name}" already exists at "${project.root}".`,
        );
      continue;
    }
    if (project.root === root)
      throw new Error(
        `Directory "${root}" already contains project "${peer}".`,
      );
    if (!sources && project.root !== '.' && overlaps(root, project.root)) {
      throw new Error(
        `AsyncAPI project root "${root}" overlaps project "${peer}" at "${project.root}".`,
      );
    }
    roots.push(project.root);
    const manifest = posix.join(project.root, codegenManifest);
    if (
      tree.isFile(manifest) &&
      (!graph ||
        Object.values(project.targets ?? {}).some(
          ({ executor }) => executor === asyncapiPlugin + ':codegen',
        ))
    ) {
      generated.set(
        peer,
        projectOutput(
          project.root,
          parseGeneratedConfiguration(readJson(tree, manifest)),
        ),
      );
    }

    if (
      !options ||
      project.metadata?.asyncapi === undefined ||
      (graph &&
        !Object.values(project.targets ?? {}).some(
          ({ executor }) => executor === asyncapiPlugin + ':bundle',
        ))
    )
      continue;
    const bundle = graph
      ? resolveAsyncApiContract(graph, peer).bundle
      : resolveAsyncApiBundle(peer, options);
    bundles.set(peer + ':' + bundle.target, bundle.output);
    if (!sources) continue;
    const metadata = parseAsyncApiContractMetadata(
      project.metadata.asyncapi,
      peer,
    );
    const files = discoverContractFiles(project.root, metadata, (file) => {
      checkLocation(tree, file);
      return tree.read(file, 'utf8');
    }).files;
    inputs.push(...files);
  }

  const foreign = foreignContractOutputs(peers);
  if (sources && options) {
    const { output, target } = resolveAsyncApiBundle(name, options);
    checkLocation(tree, output);
    assertBundleIsolation(
      name + ':' + target,
      output,
      [...bundles, ...generated, ...foreign],
      inputs,
      roots,
    );
  }
  for (const [peer, path] of bundles)
    assertBundleIsolation(peer, path, [], ownInputs, [root]);
  const conflict = [...generated, ...foreign].find(
    ([owner, path]) => !owner.startsWith(name + ':') && overlaps(path, root),
  );
  if (conflict)
    throw new Error(
      `AsyncAPI project root "${root}" overlaps output "${conflict[1]}" from "${conflict[0]}".`,
    );
}
