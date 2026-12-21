import { lstatSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { checkLocation, relativePath } from '../generators/paths';
import type { AsyncApiContractMetadata } from './metadata';
import { collectLocalDocuments } from './sources';
import { collectRulesets } from './rulesets';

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
  return discoverContractFiles(root, metadata, (file) =>
    readWorkspaceFile(workspace, file),
  );
}

export function discoverContractFiles(
  root: string,
  metadata: AsyncApiContractMetadata,
  read: (file: string) => string | null,
) {
  const entry = posix.join(root, metadata.entry);
  const ruleset =
    metadata.ruleset === undefined
      ? undefined
      : posix.join(root, metadata.ruleset);
  const files = new Set([entry, ...(ruleset ? [ruleset] : [])]);
  let referencesComplete = false;
  try {
    for (const file of collectLocalDocuments(entry, read).keys())
      files.add(file);
    referencesComplete = true;
  } catch {
    // Validation reports the document error. An incomplete input set cannot be cached.
  }
  let rulesComplete = !ruleset;
  if (ruleset) {
    try {
      const { documents, complete } = collectRulesets(ruleset, read);
      for (const file of documents.keys()) files.add(file);
      rulesComplete = complete;
    } catch {
      // The lint executor reports missing or malformed rulesets.
    }
  }
  return { files, referencesComplete, rulesComplete, ruleset };
}
