import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

export const TESTED_OASDIFF_VERSION = '1.46.0';

export interface CompareOpenApiOptions {
  cwd: string;
  baseline: string;
  revision: string;
  binary?: string;
  failOn?: 'error' | 'warning';
}

export interface OasdiffChange {
  id: string;
  text: string;
  level: 1 | 2 | 3;
  operation?: string;
  operationId?: string;
  path?: string;
}

export interface OasdiffComparison {
  status: 'pass' | 'breaking';
  changes: OasdiffChange[];
  stderr: string;
}

export function compareOpenApi(
  options: CompareOpenApiOptions,
): OasdiffComparison {
  const {
    cwd,
    baseline,
    revision,
    binary = 'oasdiff',
    failOn = 'error',
  } = options;
  const result = runOasdiff(
    cwd,
    binary,
    [
      'breaking',
      resolve(cwd, baseline),
      resolve(cwd, revision),
      '--format=json',
      // Use package defaults even if the workspace has an oasdiff config.
      `--config=${resolve(__dirname, 'defaults.json')}`,
      '--allow-external-refs=false',
      '--fetch=false',
      '--open=false',
      `--fail-on=${failOn === 'warning' ? 'WARN' : 'ERR'}`,
    ],
    [0, 1],
  );

  const changes = parseChanges(result.stdout);
  const threshold = failOn === 'warning' ? 2 : 3;
  const isBreaking = changes.some(({ level }) => level >= threshold);
  if (isBreaking !== (result.status === 1)) {
    throw new Error(
      `oasdiff exit ${result.status} disagrees with the reported severities.`,
    );
  }

  return {
    status: isBreaking ? 'breaking' : 'pass',
    changes,
    stderr: result.stderr,
  };
}
function runOasdiff(
  cwd: string,
  binary: string,
  args: string[],
  allowedExitCodes: number[] = [0],
) {
  const result = spawnSync(binary, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) {
    const { code } = result.error as NodeJS.ErrnoException;
    const hint =
      code === 'ENOENT'
        ? ` Install oasdiff ${TESTED_OASDIFF_VERSION} and add it to PATH, or set oasdiffBinary to its executable path.`
        : '';
    throw new Error(
      `Cannot run oasdiff (${binary}). ${result.error.message}.${hint}`,
      {
        cause: result.error,
      },
    );
  }
  if (result.status === null || !allowedExitCodes.includes(result.status)) {
    const termination = result.signal
      ? `signal ${result.signal}`
      : `exit ${result.status}`;
    const detail = result.stderr.trim() || 'no diagnostic output';
    throw new Error(`oasdiff failed (${termination}). ${detail}`);
  }
  return result;
}

function isChange(value: unknown): value is OasdiffChange {
  if (value === null || typeof value !== 'object') return false;

  const change = value as Record<string, unknown>;
  return (
    typeof change.id === 'string' &&
    typeof change.text === 'string' &&
    (change.level === 1 || change.level === 2 || change.level === 3) &&
    ['operation', 'operationId', 'path'].every(
      (key) => change[key] === undefined || typeof change[key] === 'string',
    )
  );
}

function parseChanges(stdout: string): OasdiffChange[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new Error('oasdiff returned invalid JSON.', { cause: error });
  }
  if (!Array.isArray(parsed) || !parsed.every(isChange)) {
    throw new Error(
      'oasdiff returned invalid JSON. Expected a list of changes.',
    );
  }
  return parsed;
}

export function getOasdiffVersion({
  cwd,
  binary = 'oasdiff',
}: {
  cwd: string;
  binary?: string;
}): string {
  const { stdout } = runOasdiff(cwd, binary, ['--version']);
  const version = /^oasdiff version v?(\S+)$/.exec(stdout.trim())?.[1];
  if (!version)
    throw new Error(`Cannot read the oasdiff version from ${binary}.`);
  return version;
}
