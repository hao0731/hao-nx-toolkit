import { lstatSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { checkLocation, relativePath } from '../generators/paths';
import type { AsyncApiContractMetadata } from './metadata';
import { collectLocalDocuments } from './sources';

export function workspacePath(
  root: string,
  label: string,
  path: string,
): string {
  const file = relativePath(path, label);
  checkLocation({ root, isFile: () => false }, file);
  return join(root, file);
}

export function readWorkspaceFile(root: string, file: string): string | null {
  const path = workspacePath(root, 'AsyncAPI input', file);
  return lstatSync(path, { throwIfNoEntry: false })?.isFile()
    ? readFileSync(path, 'utf8')
    : null;
}

export function readContractDocuments(
  workspace: string,
  root: string,
  { entry }: AsyncApiContractMetadata,
) {
  return collectLocalDocuments(posix.join(root, entry), (file) =>
    readWorkspaceFile(workspace, file),
  );
}

/** Discovery keeps invalid contracts runnable so their executors can diagnose errors. */
export function discoverInputs(
  workspace: string,
  root: string,
  metadata: AsyncApiContractMetadata,
) {
  const entry = posix.join(root, metadata.entry);
  const ruleset =
    metadata.ruleset === undefined
      ? undefined
      : posix.join(root, metadata.ruleset);
  const files = new Set([entry, ...(ruleset ? [ruleset] : [])]);
  let referencesComplete = false;
  try {
    for (const file of readContractDocuments(workspace, root, metadata).keys())
      files.add(file);
    referencesComplete = true;
  } catch {
    // Validation reports the document error. An incomplete input set cannot be cached.
  }
  return { files, referencesComplete, ruleset };
}
