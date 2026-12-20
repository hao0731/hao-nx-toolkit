import type { ExecutorContext } from '@nx/devkit';
import { lstatSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { collectLocalDocuments } from '../config/sources';
import {
  checkLocation,
  projectName,
  relativePath,
  validateContractFilePath,
} from '../generators/paths';

export function workspacePath(
  root: string,
  label: string,
  path: string,
): string {
  const file = relativePath(path, label);
  checkLocation({ root, isFile: () => false }, file);
  return join(root, file);
}

export function contractFiles(context: ExecutorContext) {
  const name = projectName(context.projectName ?? '');
  const project = context.projectGraph.nodes[name]?.data;
  const metadata = project?.metadata?.asyncapi as
    { entry?: unknown; ruleset?: unknown } | undefined;
  if (!project || typeof metadata?.entry !== 'string') {
    throw new Error(`Project "${name}" must declare metadata.asyncapi.entry.`);
  }
  const entry = posix.join(
    project.root,
    validateContractFilePath(metadata.entry),
  );
  const documents = collectLocalDocuments(entry, (file) => {
    const path = workspacePath(context.root, 'AsyncAPI input', file);
    return lstatSync(path, { throwIfNoEntry: false })?.isFile()
      ? readFileSync(path, 'utf8')
      : null;
  });
  return {
    name,
    projectRoot: project.root,
    entry,
    documents,
    ruleset: metadata.ruleset,
  };
}
