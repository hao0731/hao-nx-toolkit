import type { ExecutorContext } from '@nx/devkit';
import { posix } from 'node:path';
import { readContractDocuments } from '../config/files';
import { parseAsyncApiContractMetadata } from '../config/metadata';
import { projectName } from '../generators/paths';
export { workspacePath } from '../config/files';

export function contractFiles(context: ExecutorContext) {
  const name = projectName(context.projectName ?? '');
  const project = context.projectGraph.nodes[name]?.data;
  if (!project) {
    throw new Error(`Project "${name}" must declare metadata.asyncapi.entry.`);
  }
  const metadata = parseAsyncApiContractMetadata(
    project.metadata?.asyncapi,
    name,
  );
  return {
    name,
    projectRoot: project.root,
    entry: posix.join(project.root, metadata.entry),
    documents: readContractDocuments(context.root, project.root, metadata),
    ruleset: metadata.ruleset,
  };
}
