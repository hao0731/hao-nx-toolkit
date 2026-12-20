import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { parse } from 'yaml';
import { normalizeRelativePath, resolveWorkspacePath } from '../config';
import { validateSelfContained } from './references';

export type BaselineIdentity =
  | { kind: 'git'; sha: string; entry: string }
  | { kind: 'file'; file: string; sha256: string };

export interface BaselineArtifact {
  path: string;
  identity: BaselineIdentity;
}

export type ConsumeBaseline<T> = (artifact: BaselineArtifact) => T | Promise<T>;

export async function withBaselineDirectory<T>(
  use: (directory: string) => Promise<T>,
): Promise<T> {
  const temporary = await mkdtemp(join(tmpdir(), 'hao-openapi-baseline-'));
  try {
    return await use(temporary);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function withFileBaseline<T>(
  root: string,
  baselineFile: string,
  consume: ConsumeBaseline<T>,
): Promise<T> {
  const file = normalizeRelativePath(baselineFile, 'baselineFile');
  const source = `baselineFile "${file}"`;
  const path = resolveWorkspacePath(root, file, source);
  let bytes: Buffer;
  let document: object;
  try {
    if (!(await stat(path)).isFile())
      throw new Error('Expected a regular file.');
    bytes = await readFile(path);
    document = readOpenApi(bytes);
  } catch (cause) {
    throw new Error(
      `Cannot read a valid OpenAPI baselineFile at "${file}". Provide an existing bundled OpenAPI artifact.`,
      { cause },
    );
  }

  validateSelfContained(document, source);

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return withBaselineDirectory(async (directory) => {
    const staged = join(
      directory,
      extname(file).toLowerCase() === '.json'
        ? 'baseline.json'
        : 'baseline.yaml',
    );
    await writeFile(staged, bytes);
    return consume({ path: staged, identity: { kind: 'file', file, sha256 } });
  });
}

export function readOpenApi(bytes: Buffer): object {
  const document: unknown = parse(bytes.toString('utf8'), { merge: true });
  if (
    !document ||
    typeof document !== 'object' ||
    !('openapi' in document) ||
    typeof document.openapi !== 'string' ||
    !/^3\.\d+\.\d+$/.test(document.openapi) ||
    !('info' in document) ||
    !document.info ||
    typeof document.info !== 'object'
  ) {
    throw new Error('Expected an OpenAPI 3 document with an info object.');
  }
  return document;
}
