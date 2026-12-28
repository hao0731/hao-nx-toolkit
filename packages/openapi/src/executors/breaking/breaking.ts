import type { PromiseExecutor } from '@nx/devkit';
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import {
  historicalInventory,
  historicalConfigForEntry,
  currentInventory,
  compareInventories,
} from '../../baseline/inventory';
import {
  resolveGitBaseline,
  withFileBaseline,
  withGitBaselineBundle,
  type BaselineArtifact,
} from '../../baseline';
import {
  parseOpenApiContractMetadata,
  resolveBreakingOptions,
  resolveWorkspacePath,
} from '../../config';
import { readOpenApiPluginOptions, resolveOpenApiContract } from '../../devkit';
import {
  compareOpenApi,
  getOasdiffVersion,
  type OasdiffSource,
} from '../../tools/oasdiff';
import {
  emitReport,
  resolveReportFile,
  restoreReportFileTemplate,
  type BreakingReport,
} from './report';
import type { BreakingExecutorSchema } from './schema';

function sourceCoordinates(source?: OasdiffSource) {
  if (source === undefined) return;
  // The report identifies the bundles separately from their local paths.
  const { line, column, endLine, endColumn } = source;
  return { line, column, endLine, endColumn };
}

const breaking: PromiseExecutor<BreakingExecutorSchema> = async (
  cliOptions,
  context,
) => {
  const { projectName, projectGraph, root, nxJsonConfiguration } = context;
  if (!projectName) throw new Error('OpenAPI breaking requires a project.');

  const descriptor = resolveOpenApiContract(projectGraph, projectName);
  const source = `Project "${projectName}"`;
  const metadata = parseOpenApiContractMetadata(
    projectGraph.nodes[projectName].data.metadata?.openapi,
    source,
  );
  const workspaceOptions = readOpenApiPluginOptions(nxJsonConfiguration);
  const options = resolveBreakingOptions(
    typeof cliOptions.reportFile === 'string'
      ? {
          ...cliOptions,
          reportFile: restoreReportFileTemplate(
            cliOptions.reportFile,
            projectName,
            context,
          ),
        }
      : cliOptions,
    metadata.breaking,
    workspaceOptions.breaking,
  );
  const revisionFile = descriptor.bundle.output;
  const report: BreakingReport = {
    version: 1,
    protocol: 'openapi',
    project: projectName,
    baseline:
      options.baselineFile !== undefined
        ? { kind: 'file', file: options.baselineFile }
        : { kind: 'git', ref: options.against },
    revision: { file: revisionFile },
    engine: { name: 'oasdiff', version: null },
    failOn: options.failOn,
    policy:
      options.policy.source === 'baseline'
        ? { source: 'baseline' }
        : options.policy,
    status: 'error',
    result: 'error',
    decision: 'fail',
    success: false,
    findings: [],
    summary: '',
    changes: [],
  };

  let phase: NonNullable<BreakingReport['error']>['phase'] = 'revision';
  try {
    const revision = resolveWorkspacePath(
      root,
      revisionFile,
      'Revision bundle',
    );
    const file = await lstat(revision).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!file?.isFile()) {
      throw new Error(
        `Missing or invalid revision bundle "${revisionFile}". Run nx run ${projectName}:${descriptor.bundle.target} to regenerate it.`,
      );
    }
    report.revision.sha256 = createHash('sha256')
      .update(await readFile(revision))
      .digest('hex');

    phase = 'comparison';
    let severityLevels: string | undefined;
    if (options.severityLevels) {
      const { file, relativeTo } = options.severityLevels;
      const severityRoot =
        relativeTo === 'project' && descriptor.root !== '.'
          ? resolveWorkspacePath(root, descriptor.root, 'OpenAPI contract root')
          : root;
      const label = `OpenAPI severityLevels "${file}" (${relativeTo}-relative)`;
      severityLevels = resolveWorkspacePath(severityRoot, file, label);
      const levelsFile = await lstat(severityLevels).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return undefined;
          throw error;
        },
      );
      if (!levelsFile?.isFile()) {
        throw new Error(
          `${label} must point to an existing regular oasdiff severity levels file.`,
        );
      }
    }

    phase = 'baseline';
    function compareBaseline(artifact: BaselineArtifact) {
      phase = 'comparison';
      report.baseline = artifact.identity;
      report.engine.version = getOasdiffVersion({
        cwd: root,
        binary: options.oasdiffBinary,
      });
      const comparison = compareOpenApi({
        cwd: root,
        baseline: artifact.path,
        revision,
        binary: options.oasdiffBinary,
        failOn: options.failOn,
        severityLevels,
      });
      if (comparison.stderr.trim()) console.error(comparison.stderr.trim());
      report.status = report.result = comparison.status;
      const threshold = options.failOn === 'warning' ? 2 : 3;
      report.findings = comparison.changes.map((change) => {
        const { level, id, text, operation, operationId, path } = change;
        return {
          classification:
            level === 3 ? 'breaking' : level === 2 ? 'warning' : 'info',
          action:
            level >= threshold && report.policy.mode === 'enforce'
              ? 'fail'
              : level >= 2
                ? 'warn'
                : 'pass',
          location: [operation, path].filter(Boolean).join(' ') || revisionFile,
          message: text,
          ruleId: id,
          level,
          severity: level === 3 ? 'error' : level === 2 ? 'warning' : 'info',
          operation,
          operationId,
          path,
          section: change.section,
          fingerprint: change.fingerprint,
          baseSource: sourceCoordinates(change.baseSource),
          revisionSource: sourceCoordinates(change.revisionSource),
        };
      });
      report.decision = report.findings.some(({ action }) => action === 'fail')
        ? 'fail'
        : report.findings.some(({ action }) => action === 'warn')
          ? 'warn'
          : 'pass';
      report.summary =
        comparison.status === 'pass'
          ? `No API changes reached the ${options.failOn} threshold.`
          : `API changes reached the ${options.failOn} threshold.`;
      report.changes = comparison.changes.map(
        ({ level, id, text, operation, operationId, path }) => ({
          severity: level === 3 ? 'error' : level === 2 ? 'warning' : 'info',
          rule: id,
          summary: text,
          operation,
          operationId,
          path,
        }),
      );
    }
    if (options.baselineFile !== undefined) {
      await withFileBaseline(root, options.baselineFile, compareBaseline);
    } else {
      const snapshot = resolveGitBaseline(root, options.against);
      report.baseline = {
        kind: 'git',
        ref: options.against,
        sha: snapshot.sha,
      };
      if (
        options.policy.source === 'current' &&
        options.baselineEntry &&
        Object.keys(options.renames).length === 0
      ) {
        report.baseline.entry = options.baselineEntry;
        await withGitBaselineBundle(
          root,
          snapshot,
          {
            entry: options.baselineEntry,
            redoclyConfig: historicalConfigForEntry(
              snapshot,
              projectName,
              options.baselineEntry,
            ),
          },
          compareBaseline,
        );
      } else {
        const historical = historicalInventory(snapshot);
        const current = currentInventory(projectGraph);
        const { renamedFrom, missing } = compareInventories(
          historical,
          current,
          options.renames,
        );
        const historicalName = renamedFrom.get(projectName) ?? projectName;
        const previous = historical.get(historicalName);
        if (
          options.policy.source === 'baseline' &&
          !previous &&
          !options.baselineEntry &&
          missing.length === 0
        ) {
          report.policy.mode = 'enforce';
          report.policyOrigin = {
            revision: snapshot.sha,
            fields: { mode: 'default' },
            reason: 'new-project',
          };
        }
        if (previous) {
          if (options.policy.source === 'baseline') {
            report.policy.mode =
              previous.projectMode ?? previous.workspaceMode ?? 'enforce';
            report.policyOrigin = {
              revision: snapshot.sha,
              project: historicalName,
              fields: {
                mode: previous.projectMode
                  ? 'project'
                  : previous.workspaceMode
                    ? 'workspace'
                    : 'default',
              },
            };
          }
          if (
            options.baselineEntry &&
            options.baselineEntry !== previous.entry
          ) {
            throw new Error(
              `baselineEntry "${options.baselineEntry}" does not match the registered historical entry "${previous.entry}" for "${historicalName}". Use the mapped entry or remove baselineEntry.`,
            );
          }
          report.baseline.entry = previous.entry;
          await withGitBaselineBundle(
            root,
            snapshot,
            previous,
            compareBaseline,
          );
        } else if (
          options.onMissingBaseline === 'skip-new' &&
          !options.baselineEntry
        ) {
          if (missing.length) {
            throw new Error(
              `Cannot skip "${projectName}" while historical OpenAPI contracts disappeared: ${missing.join(', ')}. Restore them or declare breaking.renames.`,
            );
          }
          report.status = report.result = 'skipped-new';
          report.decision = 'pass';
          report.summary =
            'The baseline inventory confirms this is a new OpenAPI contract.';
        } else {
          const guidance =
            options.policy.source === 'baseline'
              ? 'Use a Git baseline with the tracked contract declaration, declare a verified rename, or request skip-new for a verified new contract with no explicit entry.'
              : 'Supply baselineEntry or baselineFile, or request skip-new for a verified new contract.';
          throw new Error(
            `No historical OpenAPI contract named "${projectName}" exists at "${snapshot.sha}". ${guidance}`,
          );
        }
      }
    }
  } catch (error) {
    report.status = report.result = 'error';
    report.decision = 'fail';
    report.error = { phase };
    report.changes = [];
    report.summary = error instanceof Error ? error.message : String(error);
    report.findings = [
      {
        classification: 'error',
        action: 'fail',
        location: phase,
        message: report.summary,
      },
    ];
  }

  report.success = report.decision !== 'fail';
  try {
    const reportFile = options.reportFile
      ? resolveReportFile(options.reportFile, projectName, context)
      : undefined;
    await emitReport(report, options.format, reportFile);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const diagnostic = `Cannot save OpenAPI reportFile "${options.reportFile}": ${message}`;
    if (options.format === 'json') console.error(diagnostic);
    report.status = report.result = 'error';
    report.decision = 'fail';
    report.success = false;
    report.error = { phase: 'report' };
    report.summary = diagnostic;
    report.findings.push({
      classification: 'error',
      action: 'fail',
      location: options.reportFile ?? 'reportFile',
      message: diagnostic,
    });
    await emitReport(report, options.format);
  }
  return { success: report.success };
};

export default breaking;
