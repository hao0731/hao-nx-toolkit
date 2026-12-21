import {
  createProjectGraphAsync,
  workspaceRoot,
  type ProjectConfiguration,
  type Tree,
} from '@nx/devkit';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { discoverContractFiles } from '../config/files';
import {
  assertBundleIsolation,
  foreignContractOutputs,
} from '../config/bundle-isolation';
import { overlaps } from '../config/generated';
import { parseAsyncApiContractMetadata } from '../config/metadata';
import {
  asyncapiPlugin,
  type ResolvedAsyncApiPluginOptions,
} from '../config/plugin';
import { resolveAsyncApiBundle } from '../devkit/contract';
import { checkLocation } from './paths';

export async function preflightBundle(
  tree: Tree,
  projects: ReadonlyMap<string, ProjectConfiguration>,
  name: string,
  root: string,
  options: ResolvedAsyncApiPluginOptions,
  sources?: Iterable<string>,
) {
  // Nx reads the disk graph, so overlay-only Tree state must use Tree projects.
  const graph =
    tree.root === workspaceRoot &&
    tree.listChanges().length === 0 &&
    existsSync(join(tree.root, 'nx.json'))
      ? await createProjectGraphAsync()
      : undefined;
  const peers = graph
    ? new Map(Object.values(graph.nodes).map(({ name, data }) => [name, data]))
    : projects;
  const ownInputs = Array.from(sources ?? []);
  const inputs = [...ownInputs];
  const roots = [root];
  const bundles = new Map<string, string>();
  for (const [peer, project] of peers) {
    if (peer === name) {
      if (root !== project.root)
        throw new Error(
          `Project "${name}" already exists at "${project.root}".`,
        );
      continue;
    }
    roots.push(project.root);
    if (
      project.metadata?.asyncapi === undefined ||
      (graph &&
        !Object.values(project.targets ?? {}).some(
          ({ executor }) => executor === asyncapiPlugin + ':bundle',
        ))
    )
      continue;
    const bundle = resolveAsyncApiBundle(peer, options);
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
  if (sources) {
    const { output, target } = resolveAsyncApiBundle(name, options);
    checkLocation(tree, output);
    assertBundleIsolation(
      name + ':' + target,
      output,
      [...bundles, ...foreign],
      inputs,
      roots,
    );
  }
  for (const [peer, path] of bundles)
    assertBundleIsolation(peer, path, [], ownInputs, [root]);
  if (!sources && foreign.some(([, path]) => overlaps(path, root)))
    throw new Error(
      `AsyncAPI generated project root "${root}" overlaps another contract output.`,
    );
}
