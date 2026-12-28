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
import { resolveBundleOutput, resolveWorkspacePath } from '../../config';
import type { BaselineIdentity } from '../../baseline';
import type { OasdiffSource } from '../../tools/oasdiff';

type Status = 'pass' | 'breaking' | 'skipped-new' | 'error';
type Action = 'pass' | 'warn' | 'fail';

export interface BreakingReport {
  version: 1;
  protocol: 'openapi';
  project: string;
  baseline:
    | BaselineIdentity
    | { kind: 'file'; file: string }
    | { kind: 'git'; ref: string; sha?: string; entry?: string };
  revision: { file: string; sha256?: string };
  failOn: 'error' | 'warning';
  engine: { name: 'oasdiff'; version: string | null };
  policy: { mode?: 'enforce' | 'warn'; source: 'current' | 'baseline' };
  policyOrigin?: {
    revision: string;
    project?: string;
    fields: { mode: 'project' | 'workspace' | 'default' };
    reason?: 'new-project';
  };
  status: Status;
  result: Status;
  decision: Action;
  success: boolean;
  findings: {
    classification: 'breaking' | 'warning' | 'info' | 'error';
    action: Action;
    location: string;
    message: string;
    ruleId?: string;
    severity?: 'error' | 'warning' | 'info';
    level?: 1 | 2 | 3;
    operation?: string;
    operationId?: string;
    path?: string;
    section?: string;
    fingerprint?: string;
    baseSource?: Omit<OasdiffSource, 'file'>;
    revisionSource?: Omit<OasdiffSource, 'file'>;
  }[];
  summary: string;
  error?: { phase: 'revision' | 'baseline' | 'comparison' | 'report' };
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
  const { policyOrigin } = report;
  const provenance = [
    `Policy source: ${report.policy.source}.`,
    ...(policyOrigin
      ? [
          `Revision: ${policyOrigin.revision}.`,
          ...(policyOrigin.project
            ? [`Historical project: ${policyOrigin.project}.`]
            : []),
          `Mode origin: ${policyOrigin.fields.mode}.`,
          ...(policyOrigin.reason ? [`Reason: ${policyOrigin.reason}.`] : []),
        ]
      : []),
  ].join(' ');
  const baseline =
    report.baseline.kind === 'file'
      ? `${report.baseline.file}${'sha256' in report.baseline ? ` (${report.baseline.sha256})` : ''}`
      : 'ref' in report.baseline
        ? [report.baseline.ref, report.baseline.sha, report.baseline.entry]
            .filter(Boolean)
            .join(' ')
        : `${report.baseline.sha}:${report.baseline.entry}`;
  return [
    `OpenAPI breaking for "${report.project}": ${report.error ? `${report.error.phase} ` : ''}${report.status} (${report.decision}). ${report.summary}`,
    `Baseline ${baseline} → revision ${report.revision.file}. Threshold: ${report.failOn}. Policy: ${report.policy.mode ?? 'unresolved'}. Engine: oasdiff ${report.engine.version ?? 'unavailable'}.`,
    provenance,
    ...report.findings.map(
      ({ severity, classification, action, location, ruleId, message }) =>
        [
          `[${severity ?? classification}] (${action})`,
          location,
          ruleId,
          message,
        ]
          .filter(Boolean)
          .join(' '),
    ),
  ].join('\n');
}

export function restoreReportFileTemplate(
  reportFile: string,
  project: string,
  { taskGraph, targetName }: ExecutorContext,
): string {
  // Nx interpolates string overrides before running affected tasks. The
  // original argument lets us encode scoped names and distinguish templates
  // from literal paths that need a per-project suffix.
  const task = Object.values(taskGraph?.tasks ?? {}).find(
    ({ target }) => target.project === project && target.target === targetName,
  );
  const args = task?.overrides.__overrides_unparsed__;
  if (!Array.isArray(args)) return reportFile;

  const flag = '--reportFile';
  let template: unknown;
  for (const [index, arg] of args.entries()) {
    if (arg === flag) template = args[index + 1];
    else if (typeof arg === 'string' && arg.startsWith(`${flag}=`)) {
      template = arg.slice(flag.length + 1);
    }
  }
  if (
    typeof template === 'string' &&
    template.includes('{projectName}') &&
    template.replaceAll('{projectName}', () => project) === reportFile
  ) {
    return template;
  }
  return reportFile;
}

export function resolveReportFile(
  reportFile: string,
  project: string,
  { projectGraph, root, taskGraph }: ExecutorContext,
): string {
  // Use the same portable, collision-free project component as the bundle path.
  const projectComponent = posix.basename(
    posix.dirname(resolveBundleOutput(project)),
  );
  let relative = reportFile
    .replaceAll('{protocol}', 'openapi')
    .replaceAll('{projectName}', projectComponent);
  if (!reportFile.includes('{projectName}')) {
    const breakingTasks = Object.values(taskGraph?.tasks ?? {}).filter(
      ({ target }) =>
        projectGraph.nodes[target.project]?.data.targets?.[target.target]
          ?.executor === '@hao-nx-toolkit/openapi:breaking',
    );
    if (breakingTasks.some(({ target }) => target.project !== project)) {
      const component =
        'project-' + createHash('sha256').update(project).digest('hex');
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
      (previous.protocol === 'openapi' ||
        (previous.protocol === undefined &&
          Array.isArray(previous.changes) &&
          ['error', 'warning'].includes(previous.failOn))) &&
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
