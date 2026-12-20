import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { readWorkspaceFile, workspacePath } from '../../config/files';
import type { Finding } from '../../baseline/compare';

export interface Report {
  protocol: 'asyncapi';
  project: string;
  baseline: {
    kind: 'git' | 'artifact';
    identifier: string;
    entry?: string;
  } | null;
  revision: string | null;
  toolVersions: Record<string, string>;
  status: 'pass' | 'breaking' | 'review-required' | 'error' | 'skipped-new';
  findings: Finding[];
}

export function startReport(project: string): Report {
  return {
    protocol: 'asyncapi',
    project,
    baseline: null,
    revision: null,
    toolVersions: {},
    status: 'error',
    findings: [],
  };
}

export function recordFailure(report: Report, error: unknown) {
  report.status = 'error';
  report.findings.push({
    severity: 'error',
    ruleId: 'comparison-error',
    location: '/',
    message: error instanceof Error ? error.message : String(error),
  });
}

export function finishReport(report: Report) {
  report.status = report.findings.some(
    ({ severity }) => severity === 'breaking',
  )
    ? 'breaking'
    : report.findings.length
      ? 'review-required'
      : 'pass';
}

export async function emitReport(
  root: string,
  report: Report,
  format: 'text' | 'json' = 'text',
  destination?: string,
) {
  const component = 'asyncapi-' + encodeURIComponent(report.project);
  if (destination) {
    const expanded = destination.replaceAll('{projectName}', component);
    const extension = extname(expanded);
    const relative =
      expanded === destination
        ? expanded.slice(0, expanded.length - extension.length) +
          '.' +
          component +
          extension
        : expanded;
    if (
      relative
        .split('/')
        .some((part) => ['.git', 'node_modules', '.nx', '..'].includes(part))
    ) {
      throw new Error(
        'reportFile must be outside Git, Nx state and installed dependencies.',
      );
    }
    const file = workspacePath(root, 'reportFile', relative);
    const previous = readWorkspaceFile(root, relative);
    if (previous !== null) {
      let owned = false;
      try {
        const value: Partial<Report> = JSON.parse(previous);
        owned =
          value.protocol === report.protocol &&
          value.project === report.project &&
          Array.isArray(value.findings) &&
          typeof value.status === 'string';
      } catch {
        // A pre-existing user file is never an owned report.
      }
      if (!owned)
        throw new Error(
          'reportFile already exists and is not a report for this project.',
        );
    }
    const parent = dirname(file);
    await mkdir(parent, { recursive: true });
    const staging = await mkdtemp(join(parent, '.asyncapi-report-'));
    try {
      const output = join(staging, 'report');
      await writeFile(output, JSON.stringify(report, null, 2) + '\n', {
        flag: 'wx',
      });
      await rename(output, workspacePath(root, 'reportFile', relative));
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  if (format === 'json') console.log(JSON.stringify(report, null, 2));
  else {
    console.log(
      `AsyncAPI ${report.project}: ${report.status} (${report.baseline?.identifier ?? 'no baseline'})`,
    );
    for (const finding of report.findings) {
      console.log(
        `[${finding.severity}] ${finding.ruleId} ${finding.location}: ${finding.message}`,
      );
    }
  }
}
