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
  reportIncomplete = false,
) {
  return discoverContractFiles(
    root,
    metadata,
    (file) => readWorkspaceFile(workspace, file),
    reportIncomplete,
  );
}

export function discoverContractFiles(
  root: string,
  metadata: AsyncApiContractMetadata,
  read: (file: string) => string | null,
  reportIncomplete = false,
) {
  const entry = posix.join(root, metadata.entry);
  const ruleset =
    metadata.ruleset === undefined
      ? undefined
      : posix.join(root, metadata.ruleset);
  const files = new Set([entry, ...(ruleset ? [ruleset] : [])]);
  const inputErrors: Array<{ file: string; cause: unknown }> = [];
  const collectRead = reportIncomplete
    ? (file: string) => {
        files.add(file);
        return read(file);
      }
    : read;
  let referencesComplete = false;
  try {
    const documents = collectLocalDocuments(
      entry,
      collectRead,
      reportIncomplete
        ? (cause) => inputErrors.push({ file: entry, cause })
        : undefined,
    );
    for (const file of documents.keys()) files.add(file);
    referencesComplete = inputErrors.length === 0;
  } catch (cause) {
    if (reportIncomplete) inputErrors.push({ file: entry, cause });
    // Validation reports the document error. An incomplete input set cannot be cached.
  }
  let rulesComplete = !ruleset;
  if (ruleset) {
    try {
      const { documents, complete } = collectRulesets(ruleset, collectRead);
      for (const file of documents.keys()) files.add(file);
      rulesComplete = complete;
      if (!complete && reportIncomplete)
        inputErrors.push({
          file: ruleset,
          cause: new Error(
            'Some Spectral ruleset dependencies cannot be tracked. Use a local ruleset with trackable dependencies.',
          ),
        });
    } catch (cause) {
      if (reportIncomplete) inputErrors.push({ file: ruleset, cause });
      // The lint executor reports missing or malformed rulesets.
    }
  }
  return { files, referencesComplete, rulesComplete, ruleset, inputErrors };
}
