import type { ExecutorContext } from '@nx/devkit';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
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

export interface CompatibilityOptions {
  against?: string;
  baselineFile?: string;
  baselineEntry?: string;
  onMissingBaseline?: 'fail' | 'skip-new';
  renames?: Record<string, string>;
  format?: 'text' | 'json';
  reportFile?: string;
}
export interface Finding {
  ruleId: string;
  severity: 'error' | 'warning';
  location: string;
  message: string;
}
export interface Report {
  protocol: 'protobuf';
  project: string;
  baseline: string;
  revision: string;
  toolVersions: Record<string, string>;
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
    status: 'pass',
    findings: [],
  };
}

export function errorFinding(report: Report, cause: unknown) {
  report.status = 'error';
  report.findings.push({
    ruleId: 'PROTOBUF_COMPARISON_ERROR',
    severity: 'error',
    location: report.project,
    message: cause instanceof Error ? cause.message : String(cause),
  });
}

export function emitReport(
  report: Report,
  options: CompatibilityOptions,
  root: string,
) {
  const json = JSON.stringify(report, null, 2);
  const output =
    options.format === 'json'
      ? json
      : [
          `protobuf:${report.project}: ${report.status} against ${report.baseline}`,
          `Revision: ${report.revision}. Tools: ${
            Object.entries(report.toolVersions)
              .map(([tool, version]) => tool + ' ' + version)
              .join(', ') || 'unavailable'
          }.`,
          ...report.findings.map(
            ({ ruleId, location, message }) =>
              `${location}: [${ruleId}] ${message}`,
          ),
        ].join('\n');
  console.log(output);
  if (options.reportFile) {
    const path = safePath(
      root,
      options.reportFile
        .replaceAll('{protocol}', report.protocol)
        .replaceAll('{projectName}', report.project),
    );
    if (
      relative(root, path)
        .split(/[\\/]/)
        .some((part) => ['.git', '.nx', 'node_modules'].includes(part))
    ) {
      throw new Error('Choose a reportFile outside reserved directories.');
    }
    if (existsSync(path)) {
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
    }
    mkdirSync(dirname(path), { recursive: true });
    const staging = mkdtempSync(join(dirname(path), '.protobuf-report-'));
    try {
      const file = join(staging, 'report');
      writeFileSync(file, output + '\n');
      renameSync(file, path);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  return {
    success: report.status === 'pass' || report.status === 'skipped-new',
  };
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
  report.status = 'breaking';
  for (const line of result.stdout.trim().split('\n').filter(Boolean)) {
    const finding = JSON.parse(line);
    report.findings.push({
      ruleId: finding.type ?? 'BUF_BREAKING',
      severity: 'error',
      location: finding.path
        ? `${finding.path}:${finding.start_line ?? 1}:${finding.start_column ?? 1}`
        : report.project,
      message: finding.message ?? line,
    });
  }
  if (!report.findings.length) {
    report.findings.push({
      ruleId: 'BUF_BREAKING',
      severity: 'error',
      location: report.project,
      message: result.stderr || 'Buf reported breaking changes.',
    });
  }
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
  report.toolVersions.buf = readBufVersion(root);
}
