import type { ExecutorContext } from '@nx/devkit';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { resolveProtobufContract } from '../devkit';
import { readBufVersion, resolveBuf } from '../tools/buf';
import { safePath } from './contract';

type Mode = 'enforce' | 'warn';
type PolicySource = 'current' | 'baseline';
type Decision = 'pass' | 'warn' | 'fail';

export interface CompatibilityOptions {
  policy?: { mode?: Mode; source?: PolicySource };
  against?: string;
  baselineFile?: string;
  baselineEntry?: string;
  onMissingBaseline?: 'fail' | 'skip-new';
  renames?: Record<string, string>;
  format?: 'text' | 'json';
  reportFile?: string;
}
export interface Finding {
  project?: string;
  policy?: Report['policy'];
  policyOrigin?: PolicyOrigin;
  ruleId: string;
  severity: 'error' | 'warning';
  classification: 'breaking' | 'review-required' | 'error';
  action: Exclude<Decision, 'pass'>;
  native?: unknown;
  location: string;
  message: string;
}
export interface PolicyOrigin {
  revision: string;
  project?: string;
  fields: { mode: 'project' | 'workspace' | 'default' };
  reason?: 'new-project';
}

export interface Report {
  protocol: 'protobuf';
  project: string;
  baseline: string;
  revision: string;
  toolVersions: Record<string, string>;
  engine: { name: 'buf'; version: string };
  policy: { mode: Mode; source: PolicySource };
  policyOrigin?: PolicyOrigin;
  projectPolicies?: Pick<Report, 'project' | 'policy' | 'policyOrigin'>[];
  status: 'pass' | 'skipped-new' | 'breaking' | 'review-required' | 'error';
  findings: Finding[];
}

export function reportFor(context: ExecutorContext): Report {
  return {
    protocol: 'protobuf',
    project: context.projectName ?? 'protobuf',
    baseline: '',
    revision: 'unavailable',
    toolVersions: {},
    engine: { name: 'buf', version: 'unavailable' },
    policy: { mode: 'enforce', source: 'current' },
    status: 'pass',
    findings: [],
  };
}

export function errorFinding(report: Report, cause: unknown) {
  report.status = 'error';
  report.findings.push({
    ruleId: 'PROTOBUF_COMPARISON_ERROR',
    classification: 'error',
    action: 'fail',
    severity: 'error',
    location: report.project,
    message: cause instanceof Error ? cause.message : String(cause),
  });
}

function renderPolicySource(
  policy: Report['policy'],
  origin: PolicyOrigin | undefined,
) {
  if (!origin) return `Policy source: ${policy.source}.`;
  const details = [
    `revision: ${origin.revision}`,
    origin.project && `project: ${origin.project}`,
    `mode: ${origin.fields.mode}`,
    origin.reason && `reason: ${origin.reason}`,
  ].filter(Boolean);
  return `Policy source: ${policy.source} (${details.join(', ')}).`;
}

function renderReport(report: Report, format: CompatibilityOptions['format']) {
  const decision: Decision = report.findings.some(
    ({ action }) => action === 'fail',
  )
    ? 'fail'
    : report.findings.some(({ action }) => action === 'warn')
      ? 'warn'
      : 'pass';
  const success = decision !== 'fail';
  const json = JSON.stringify({ ...report, decision, success }, null, 2);
  const output =
    format === 'json'
      ? json
      : [
          `protobuf:${report.project}: ${report.status} against ${report.baseline} (decision: ${decision}, policy: ${report.policy.mode})`,
          renderPolicySource(report.policy, report.policyOrigin),
          `Revision: ${report.revision}. Tools: ${
            Object.entries(report.toolVersions)
              .map(([tool, version]) => tool + ' ' + version)
              .join(', ') || 'unavailable'
          }.`,
          ...(report.projectPolicies ?? []).map(
            ({ project, policy, policyOrigin }) =>
              `${project}: policy ${policy.mode}. ${renderPolicySource(policy, policyOrigin)}`,
          ),
          ...report.findings.map(
            ({ action, ruleId, location, message }) =>
              `${location}: [${ruleId}] ${action}: ${message}`,
          ),
        ].join('\n');
  return { output, success };
}

function writeReport(
  root: string,
  reportFile: string,
  report: Report,
  output: string,
) {
  const path = safePath(
    root,
    reportFile
      .replaceAll('{protocol}', report.protocol)
      .replaceAll('{projectName}', report.project),
  );
  if (
    relative(root, path)
      .split(/[\\/]/)
      .some((part) =>
        ['.git', '.nx', 'node_modules'].includes(part.toLowerCase()),
      )
  ) {
    throw new Error('Choose a reportFile outside reserved directories.');
  }
  mkdirSync(dirname(path), { recursive: true });
  const staging = mkdtempSync(join(dirname(path), '.protobuf-report-'));
  try {
    const file = join(staging, 'report');
    writeFileSync(file, output + '\n');
    try {
      linkSync(file, path);
      return;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
    }
    if (!lstatSync(path).isFile())
      throw new Error(`Report "${path}" must be an ordinary file.`);
    const old = readFileSync(path, 'utf8');
    let existing: Partial<Report> = {};
    try {
      existing = JSON.parse(old) ?? {};
    } catch {
      /* Preserve unrelated files. */
    }
    if (
      !old.startsWith(`${report.protocol}:${report.project}: `) &&
      (existing.protocol !== report.protocol ||
        existing.project !== report.project)
    ) {
      throw new Error(
        `Cannot overwrite non-report or another project's report at "${path}".`,
      );
    }
    renameSync(file, path);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function emitReport(
  report: Report,
  options: CompatibilityOptions,
  root: string,
) {
  let rendered = renderReport(report, options.format);
  if (options.reportFile !== undefined) {
    try {
      writeReport(root, options.reportFile, report, rendered.output);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      errorFinding(
        report,
        new Error(
          `Cannot write reportFile "${options.reportFile}". ${message}`,
          { cause },
        ),
      );
      rendered = renderReport(report, options.format);
    }
  }
  console.log(rendered.output);
  return { success: rendered.success };
}

export function withStaging<T>(action: (cwd: string) => T): T {
  const cwd = mkdtempSync(join(tmpdir(), 'protobuf-compatibility-'));
  try {
    return action(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export function invokeBuf(root: string, cwd: string, args: string[]) {
  const buf = resolveBuf(root);
  const result = spawnSync(
    buf.executable,
    [...buf.args, ...args, '--disable-symlinks'],
    {
      cwd,
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  if (result.error) throw result.error;
  return result;
}

export function compareImages(
  root: string,
  cwd: string,
  current: string,
  baseline: string,
  config: string,
  report: Report,
) {
  const result = invokeBuf(root, cwd, [
    'breaking',
    current,
    '--against',
    baseline,
    '--config',
    config,
    '--error-format',
    'json',
  ]);
  if (result.status === 0) return;
  if (result.status !== 100) {
    throw new Error(
      `Buf could not compare the images. Regenerate or replace the baselineFile with a trusted Buf image. ${result.stderr || result.stdout}`.trim(),
    );
  }
  const diagnostics = result.stdout.split('\n').filter((line) => line.trim());
  const invalidDiagnostics =
    'Buf returned invalid breaking diagnostics. Reinstall the pinned Buf dependency and retry.';
  if (!diagnostics.length) throw new Error(invalidDiagnostics);
  const findings = diagnostics.map((line): Finding => {
    let diagnostic: unknown;
    try {
      diagnostic = JSON.parse(line);
    } catch (cause) {
      throw new Error(invalidDiagnostics, { cause });
    }
    if (
      !diagnostic ||
      typeof diagnostic !== 'object' ||
      !('type' in diagnostic) ||
      typeof diagnostic.type !== 'string' ||
      !diagnostic.type.trim() ||
      !('message' in diagnostic) ||
      typeof diagnostic.message !== 'string' ||
      !diagnostic.message.trim()
    ) {
      throw new Error(invalidDiagnostics);
    }
    const { path, start_line, start_column } = diagnostic as Record<
      string,
      unknown
    >;
    return {
      ruleId: diagnostic.type,
      severity: 'error',
      classification: 'breaking',
      action: report.policy.mode === 'warn' ? 'warn' : 'fail',
      native: diagnostic,
      location:
        typeof path === 'string' && path
          ? `${path}:${typeof start_line === 'number' ? start_line : 1}:${typeof start_column === 'number' ? start_column : 1}`
          : report.project,
      message: diagnostic.message,
    };
  });
  report.status = 'breaking';
  report.findings.push(...findings);
}

export function currentInput(context: ExecutorContext) {
  if (!context.projectName || !context.projectGraph)
    throw new Error('Select a Protobuf contract with an inferred bundle.');
  const contract = resolveProtobufContract(
    context.projectGraph,
    context.projectName,
  );
  return {
    config: safePath(context.root, contract.root + '/buf.yaml'),
    image: safePath(context.root, contract.bundle.output),
  };
}

export function stageArtifact(root: string, path: string, cwd: string) {
  const file = safePath(root, path);
  if (
    !file.endsWith('.binpb') ||
    !lstatSync(file, { throwIfNoEntry: false })?.isFile()
  ) {
    throw new Error(
      `Provide an existing regular .binpb baselineFile: "${path}".`,
    );
  }
  const bytes = readFileSync(file);
  if (!bytes.length)
    throw new Error(
      `Replace the empty baselineFile "${path}" with a trusted Buf image.`,
    );
  writeFileSync(join(cwd, 'baseline.binpb'), bytes);
  return `artifact:${path}#sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export function recordBuf(root: string, report: Report) {
  report.engine.version = report.toolVersions.buf = readBufVersion(root);
}
