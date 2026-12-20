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
import { compareOpenApi } from '../../tools/oasdiff';
import { emitReport, resolveReportFile, type BreakingReport } from './report';
import type { BreakingExecutorSchema } from './schema';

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
    cliOptions,
    metadata.breaking,
    workspaceOptions.breaking,
  );
  const revisionFile = descriptor.bundle.output;
  const report: BreakingReport = {
    version: 1,
    project: projectName,
    baseline:
      options.baselineFile !== undefined
        ? { kind: 'file', file: options.baselineFile }
        : { kind: 'git', ref: options.against },
    revision: { file: revisionFile },
    failOn: options.failOn,
    result: 'error',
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

    phase = 'baseline';
    function compareBaseline(artifact: BaselineArtifact) {
      phase = 'comparison';
      report.baseline = artifact.identity;
      const comparison = compareOpenApi({
        cwd: root,
        baseline: artifact.path,
        revision,
        binary: options.oasdiffBinary,
        failOn: options.failOn,
      });
      if (comparison.stderr.trim()) console.error(comparison.stderr.trim());
      report.result = comparison.status;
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
      if (options.baselineEntry && Object.keys(options.renames).length === 0) {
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
        const predecessor = renamedFrom.get(projectName);
        const previous = historical.get(predecessor ?? projectName);
        if (previous) {
          if (
            options.baselineEntry &&
            options.baselineEntry !== previous.entry
          ) {
            throw new Error(
              `baselineEntry "${options.baselineEntry}" does not match the registered historical entry "${previous.entry}" for "${predecessor ?? projectName}". Use the mapped entry or remove baselineEntry.`,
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
          report.result = 'skipped-new';
          report.summary =
            'The baseline inventory confirms this is a new OpenAPI contract.';
        } else {
          throw new Error(
            `No historical OpenAPI contract named "${projectName}" exists at "${snapshot.sha}". Supply baselineEntry or baselineFile, or request skip-new for a verified new contract.`,
          );
        }
      }
    }
  } catch (error) {
    report.result = 'error';
    report.error = { phase };
    report.changes = [];
    report.summary = error instanceof Error ? error.message : String(error);
  }

  try {
    const reportFile = options.reportFile
      ? resolveReportFile(options.reportFile, projectName, context)
      : undefined;
    await emitReport(report, options.format, reportFile);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `Cannot save OpenAPI reportFile "${options.reportFile}": ${message}`,
    );
    return { success: false };
  }
  return {
    success: report.result === 'pass' || report.result === 'skipped-new',
  };
};

export default breaking;
