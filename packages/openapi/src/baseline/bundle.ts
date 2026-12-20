import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { parse } from 'yaml';
import { normalizeRelativePath } from '../config';
import { runRedocly } from '../tools/redocly';
import { readOpenApi, withBaselineDirectory } from './artifact';
import type { ConsumeBaseline } from './artifact';
import type { GitBaseline } from './git';
import { validateHistoricalConfig } from './redocly-config';
import {
  references,
  resolvePointer,
  validateSelfContained,
} from './references';

export interface HistoricalContract {
  entry: string;
  redoclyConfig?: string;
}

export async function withGitBaselineBundle<T>(
  root: string,
  snapshot: GitBaseline,
  contract: HistoricalContract,
  consume: ConsumeBaseline<T>,
): Promise<T> {
  const entry = normalizeRelativePath(contract.entry, 'baselineEntry');
  const source = `Git baseline "${snapshot.sha}" for "${entry}"`;
  return withBaselineDirectory(async (staging) => {
    const sources = join(staging, 'sources');
    const config = join(staging, 'trusted-redocly.yaml');
    const output = join(staging, 'baseline.yaml');
    try {
      validateHistoricalConfig(snapshot, entry, contract.redoclyConfig);
      const documents = collectSources(snapshot, entry);
      for (const [file, document] of documents) {
        const path = join(sources, file);
        await mkdir(dirname(path), { recursive: true });
        // Serialize validated plain data so the CLI receives the same YAML values
        // that were examined during reference resolution.
        await writeFile(path, document.contents, { flag: 'wx' });
      }

      await writeFile(config, '{}\n');
      const result = await runRedocly(root, staging, [
        'bundle',
        join(sources, entry),
        '--config',
        config,
        '--output',
        output,
      ]);
      if (result.code !== 0) {
        throw new Error(
          `Redocly failed with ${result.signal ?? `exit code ${result.code}`}.`,
        );
      }
      if (!(await lstat(output)).isFile()) {
        throw new Error('Redocly did not write a regular bundle file.');
      }
      validateSelfContained(readOpenApi(await readFile(output)), source);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new Error(
        `${source} could not be bundled. ${message} Fix the baseline sources or provide a trusted baselineFile artifact.`,
        { cause },
      );
    }

    return consume({
      path: output,
      identity: { kind: 'git', sha: snapshot.sha, entry },
    });
  });
}

interface SourceFile {
  document: unknown;
  contents: string;
}

function collectSources(
  snapshot: GitBaseline,
  entry: string,
): Map<string, SourceFile> {
  const documents = new Map<string, SourceFile>();
  function load(path: string): unknown {
    const previous = documents.get(path);
    if (previous) return previous.document;
    const bytes = snapshot.read(path);
    if (!bytes) throw new Error(`Missing tracked baseline file "${path}".`);
    const text = bytes.toString('utf8');
    const structured =
      path === entry || /\.(?:ya?ml|json|openapi)$/i.test(path);
    const document: unknown =
      path === entry
        ? readOpenApi(bytes)
        : structured
          ? parse(text, { merge: true })
          : text;
    const contents = structured ? JSON.stringify(document, preserveData) : text;
    documents.set(path, { document, contents });

    for (const reference of references(document)) {
      const hash = reference.indexOf('#');
      const file = hash === -1 ? reference : reference.slice(0, hash);
      const fragment = hash === -1 ? '' : reference.slice(hash + 1);
      const target = file ? localReferencePath(path, file) : path;
      if (!resolvePointer(load(target), fragment)) {
        throw new Error(`Unresolved reference "${reference}" in "${path}".`);
      }
    }
    return document;
  }

  load(entry);
  return documents;
}

function localReferencePath(source: string, reference: string): string {
  if (posix.isAbsolute(reference) || /[<>:"|?*\\]/.test(reference)) {
    throw new Error(
      `Only local relative files are allowed. Unsupported reference "${reference}" in "${source}".`,
    );
  }
  return normalizeRelativePath(
    posix.join(posix.dirname(source), reference),
    `Reference "${reference}" in "${source}"`,
  );
}

function preserveData(_key: string, value: unknown): unknown {
  if (
    (typeof value === 'number' && !Number.isFinite(value)) ||
    (value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) !== Object.prototype)
  ) {
    throw new Error('Historical source contains unsupported YAML values.');
  }
  return value;
}
