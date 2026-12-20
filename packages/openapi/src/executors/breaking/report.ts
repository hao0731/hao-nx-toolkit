import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import type { ExecutorContext } from '@nx/devkit';
import { lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, posix } from 'node:path';
import { resolveWorkspacePath } from '../../config';
import type { BaselineIdentity } from '../../baseline';

export interface BreakingReport {
  version: 1;
  project: string;
  baseline:
    | BaselineIdentity
    | { kind: 'file'; file: string }
    | { kind: 'git'; ref: string; sha?: string; entry?: string };
  revision: { file: string; sha256?: string };
  failOn: 'error' | 'warning';
  result: 'pass' | 'breaking' | 'skipped-new' | 'error';
  summary: string;
  error?: { phase: 'revision' | 'baseline' | 'comparison' };
  changes: {
    severity: 'error' | 'warning' | 'info';
    operation?: string;
    operationId?: string;
    path?: string;
    rule: string;
    summary: string;
  }[];
}

function renderText(report: BreakingReport): string {
  const baseline =
    report.baseline.kind === 'file'
      ? `${report.baseline.file}${'sha256' in report.baseline ? ` (${report.baseline.sha256})` : ''}`
      : 'ref' in report.baseline
        ? [report.baseline.ref, report.baseline.sha, report.baseline.entry]
            .filter(Boolean)
            .join(' ')
        : `${report.baseline.sha}:${report.baseline.entry}`;
  return [
    `OpenAPI breaking for "${report.project}": ${report.error ? `${report.error.phase} ` : ''}${report.result}. ${report.summary}`,
    `Baseline ${baseline} → revision ${report.revision.file}. Threshold: ${report.failOn}.`,
    ...report.changes.map((change) =>
      [
        `[${change.severity}]`,
        change.operation,
        change.path,
        change.rule,
        change.summary,
      ]
        .filter(Boolean)
        .join(' '),
    ),
  ].join('\n');
}

export function resolveReportFile(
  reportFile: string,
  project: string,
  { projectGraph, root, taskGraph }: ExecutorContext,
): string {
  // A fixed-length path component also works for scoped and case-sensitive names.
  const component =
    'project-' + createHash('sha256').update(project).digest('hex');
  let relative = reportFile.replaceAll('{projectName}', component);
  if (relative === reportFile) {
    const breakingTasks = Object.values(taskGraph?.tasks ?? {}).filter(
      ({ target }) =>
        projectGraph.nodes[target.project]?.data.targets?.[target.target]
          ?.executor === '@hao-nx-toolkit/openapi:breaking',
    );
    if (breakingTasks.some(({ target }) => target.project !== project)) {
      const { dir, name, ext } = posix.parse(relative);
      relative = posix.join(dir, `${name}.${component}${ext}`);
    }
  }
  const file = resolveWorkspacePath(root, relative, 'reportFile');
  let current = root;
  for (const component of relative.split('/')) {
    if (/^(?:\.git|node_modules)$/i.test(component)) {
      throw new Error('reportFile must be outside .git and node_modules.');
    }
    current = join(current, component);
    if (existsAsSymlink(current)) {
      throw new Error(
        `reportFile must use a path without symbolic links: "${relative}".`,
      );
    }
  }
  return file;
}

function existsAsSymlink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

function isOwnReport(contents: string, project: string): boolean {
  if (contents.startsWith(`OpenAPI breaking for "${project}": `)) return true;
  try {
    const previous = JSON.parse(contents);
    return (
      previous?.version === 1 &&
      previous.project === project &&
      ['pass', 'breaking', 'skipped-new', 'error'].includes(previous.result)
    );
  } catch {
    return false;
  }
}

async function writeReport(
  file: string,
  contents: string,
  project: string,
): Promise<void> {
  const directory = dirname(file);
  await mkdir(directory, { recursive: true });
  const existing = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!existing) {
    await writeFile(file, contents, { flag: 'wx' });
    return;
  }
  if (
    !existing.isFile() ||
    !isOwnReport(await readFile(file, 'utf8'), project)
  ) {
    throw new Error(
      'The path already exists and does not contain a report for this project. Choose a separate reportFile.',
    );
  }
  const temporary = await mkdtemp(join(directory, '.openapi-report-'));
  try {
    const staging = join(temporary, 'report');
    await writeFile(staging, contents);
    await rename(staging, file);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function emitReport(
  report: BreakingReport,
  format: 'text' | 'json',
  reportFile?: string,
): Promise<void> {
  const contents =
    format === 'json' ? JSON.stringify(report, null, 2) : renderText(report);
  if (reportFile)
    await writeReport(reportFile, contents + '\n', report.project);
  if (report.result === 'error' && format === 'text') console.error(contents);
  else console.log(contents);
}
