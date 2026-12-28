import type { ExecutorContext } from '@nx/devkit';
import { link, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { readWorkspaceFile, workspacePath } from '../../config/files';
import type { Decision, Finding, PreviewFinding } from '../../baseline/compare';
import type { CounterexampleEvidence } from '../../baseline/witness/counterexample';
import {
  completePolicy,
  type PolicyOrigin,
  type PolicyReport,
} from '../../baseline/compatibility-policy';

export interface Report extends PolicyReport {
  protocol: 'asyncapi';
  project: string;
  baseline: {
    kind: 'git' | 'artifact';
    identifier: string;
    entry?: string;
  } | null;
  revision: string | null;
  engine: { name: '@asyncapi/diff'; version: string | null };
  projectPolicies?: (PolicyReport & { project: string })[];
  decision: Decision;
  success: boolean;
  toolVersions: Record<string, string>;
  status: 'pass' | 'breaking' | 'review-required' | 'error' | 'skipped-new';
  findings: Finding[];
  shadow?: PreviewFinding[];
}

export function startReport(project: string): Report {
  return {
    protocol: 'asyncapi',
    project,
    baseline: null,
    revision: null,
    engine: { name: '@asyncapi/diff', version: null },
    policy: completePolicy('current'),
    decision: 'fail',
    success: false,
    toolVersions: {},
    status: 'error',
    findings: [],
  };
}

export function recordFailure(report: Report, error: unknown) {
  delete report.shadow;
  report.status = 'error';
  report.decision = 'fail';
  report.success = false;
  report.findings.push({
    severity: 'error',
    classification: 'error',
    action: 'fail',
    ruleId: 'comparison-error',
    location: '/',
    message: error instanceof Error ? error.message : String(error),
  });
}

export function finishReport(report: Report) {
  report.status = report.findings.some(
    ({ classification }) => classification === 'breaking',
  )
    ? 'breaking'
    : report.findings.some(
          ({ classification }) =>
            classification === 'review-required' ||
            classification === 'unclassified',
        )
      ? 'review-required'
      : 'pass';
  report.decision = report.findings.some(({ action }) => action === 'fail')
    ? 'fail'
    : report.findings.some(({ action }) => action === 'warn')
      ? 'warn'
      : 'pass';
  report.success = report.decision !== 'fail';
}

async function writeReport(
  root: string,
  report: Report,
  { path: destination, includesProject }: ReportDestination,
) {
  const project = encodeURIComponent(report.project);
  const component = report.protocol + '-' + project;
  const expanded = destination
    .replaceAll('{protocol}', report.protocol)
    .replaceAll(
      '{projectName}',
      destination.includes('{protocol}') ? project : component,
    );
  const extension = extname(expanded);
  const relative = includesProject
    ? expanded
    : expanded.slice(0, expanded.length - extension.length) +
      '.' +
      component +
      extension;
  if (
    relative
      .split('/')
      .some((part) =>
        ['.git', 'node_modules', '.nx', '..'].includes(part.toLowerCase()),
      )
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
    const destination = workspacePath(root, 'reportFile', relative);
    if (previous === null) await link(output, destination);
    else await rename(output, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

interface ReportDestination {
  path: string;
  includesProject: boolean;
}

function resolveReportDestination(
  context: ExecutorContext,
  destination: string,
): ReportDestination {
  const provided = {
    path: destination,
    includesProject: destination.includes('{projectName}'),
  };
  if (provided.includesProject || !context.projectName) return provided;
  const task = Object.values(context.taskGraph?.tasks ?? {}).find(
    ({ target }) =>
      target.project === context.projectName &&
      target.target === context.targetName &&
      target.configuration === context.configurationName,
  );
  const args: unknown = task?.overrides.__overrides_unparsed__;
  if (!Array.isArray(args)) return provided;
  // Nx expands projectName before calling the executor.
  for (let index = args.length - 1; index >= 0; index--) {
    const arg: unknown = args[index];
    if (typeof arg !== 'string' || !/^--report(?:File|-file)(?:=|$)/.test(arg))
      continue;
    const equals = arg.indexOf('=');
    const value: unknown =
      equals >= 0 ? arg.slice(equals + 1) : args[index + 1];
    if (typeof value !== 'string' || !value.includes('{projectName}'))
      return provided;
    const expanded = value.replaceAll('{projectName}', context.projectName);
    // Use the resolved path if Nx expanded additional tokens.
    return {
      path: expanded === destination ? value : destination,
      includesProject: true,
    };
  }
  return provided;
}

function describeOrigin({ revision, project, fields, reason }: PolicyOrigin) {
  return `${revision}${project ? ' project ' + project : ''} (mode: ${fields.mode}, unclassified: ${fields.unclassified}${reason ? ', reason: ' + reason : ''}).`;
}

function describeAnalyzer(analyzer: Finding['analyzer']) {
  if (!analyzer) return undefined;
  const { name, version, dialect } = analyzer;
  return `${name}@${version}${dialect ? ' (' + dialect + ')' : ''}`;
}

function describeSchemaFormats(formats: Finding['schemaFormats']) {
  if (!formats) return '';
  const describe = ({ mediaType, dialect }: typeof formats.before) =>
    dialect ? `${mediaType} (${dialect})` : mediaType;
  const before = describe(formats.before);
  const after = describe(formats.after);
  return before === after
    ? `; format: ${after}`
    : `; formats: ${before} -> ${after}`;
}

function printCounterexample(finding: Finding & CounterexampleEvidence) {
  const { changedConstraint, counterexample, counterexampleReason, direction } =
    finding;
  if (changedConstraint) {
    const before = JSON.stringify(changedConstraint.before) ?? 'absent';
    const after = JSON.stringify(changedConstraint.after) ?? 'absent';
    console.log(`  Constraint changed from ${before} to ${after}.`);
  }
  if (counterexample !== undefined) {
    const result =
      direction === 'send'
        ? 'current accepts, baseline rejects'
        : 'baseline accepts, current rejects';
    console.log(
      `  Validated counterexample (${result}) ${JSON.stringify(counterexample)}`,
    );
  } else if (counterexampleReason) {
    console.log(`  ${counterexampleReason}`);
  }
}

export async function emitReport(
  context: ExecutorContext,
  report: Report,
  format: 'text' | 'json' = 'text',
  destination?: string,
) {
  if (destination) {
    try {
      await writeReport(
        context.root,
        report,
        resolveReportDestination(context, destination),
      );
    } catch (cause) {
      recordFailure(
        report,
        new Error(
          `Cannot write AsyncAPI reportFile "${destination}": ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        ),
      );
    }
  }
  if (format === 'json') console.log(JSON.stringify(report, null, 2));
  else {
    console.log(
      `AsyncAPI ${report.project}: ${report.status} (${report.baseline?.identifier ?? 'no baseline'}), decision: ${report.decision}`,
    );
    console.log(
      `Policy ${report.policy.mode} (unclassified: ${report.policy.unclassified}). Policy source: ${report.policy.source}. Revision ${report.revision ?? 'unavailable'}. Engine ${report.engine.name}${report.engine.version ? '@' + report.engine.version : ''}.`,
    );
    if (report.policyOrigin)
      console.log(`Policy origin: ${describeOrigin(report.policyOrigin)}`);
    for (const { project, policy, policyOrigin } of report.projectPolicies ??
      []) {
      console.log(
        `Policy for ${project}: ${policy.mode} (unclassified: ${policy.unclassified}). Policy source: ${policy.source}.`,
      );
      if (policyOrigin)
        console.log(
          `Policy origin for ${project}: ${describeOrigin(policyOrigin)}`,
        );
    }
    for (const finding of report.findings) {
      const {
        analyzer,
        operation,
        direction,
        messageName,
        schemaPath,
        schemaFormats,
      } = finding;
      const use = [
        describeAnalyzer(analyzer),
        operation,
        direction,
        messageName,
        schemaPath === '' ? '/' : schemaPath,
      ]
        .filter((part) => part !== undefined)
        .join(' ');
      const formats = describeSchemaFormats(schemaFormats);
      const context =
        use || formats
          ? ` [${use}${formats}; native: ${finding.nativeClassification ?? 'no matched edit'}${finding.semanticResult ? '; semantic: ' + finding.semanticResult : ''}]`
          : '';
      console.log(
        `[${finding.classification}/${finding.action}] ${finding.ruleId ? finding.ruleId + ' ' : ''}${finding.location}${context}: ${finding.message}`,
      );
      printCounterexample(finding as Finding & CounterexampleEvidence);
    }
    if (report.shadow) {
      console.log(
        `Shadow preview (advisory): ${report.shadow.length} observations.`,
      );
      for (const row of report.shadow) {
        const active =
          row.active
            .map(
              ({ classification, action, classificationSource, path }) =>
                `${classification}/${action}${classificationSource === 'override' ? ' (override)' : ''}${path === undefined ? '' : ' at ' + (path || '/')}`,
            )
            .join(', ') || 'no active finding';
        const native =
          row.native
            .map(
              (edit) =>
                `${edit.nativeClassification} ${edit.nativeAction} ${edit.path || '/'}${edit.overrideClassification ? ' overridden to ' + edit.overrideClassification : ''}${edit.applicable ? '' : ' (related alias)'}`,
            )
            .join(', ') || 'no matching edit';
        console.log(
          `[shadow] ${row.project ?? report.project} ${[row.operation, row.direction, row.messageName, row.location || row.schemaPath || '/'].filter(Boolean).join(' ')} (${row.ruleId}, ${describeAnalyzer(row.analyzer) ?? 'no analyzer'}${describeSchemaFormats(row.schemaFormats)}) active ${active}; proposed ${row.proposed.classification}/${row.proposed.action}; native ${native}. ${row.reason}`,
        );
      }
    }
  }
}
