import type { ExecutorContext } from '@nx/devkit';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveGitSnapshot, tryGitRevision } from '../baseline/git';
import {
  compareInventories,
  currentInventory,
  historicalInventory,
} from '../baseline/inventory';
import { buildHistoricalImage, checkPolicy } from '../baseline/image';
import { relativePath } from '../generators/locations';
import {
  type CompatibilityOptions,
  compareImages,
  currentInput,
  emitReport,
  errorFinding,
  recordBuf,
  reportFor,
  stageArtifact,
  withStaging,
} from './compatibility';

function resolveOptions(
  options: CompatibilityOptions,
  context: ExecutorContext,
): CompatibilityOptions {
  const plugin = context.nxJsonConfiguration.plugins?.find(
    (entry) =>
      typeof entry !== 'string' && entry.plugin === '@hao-nx-toolkit/protobuf',
  );
  const workspace =
    typeof plugin === 'object'
      ? (plugin.options as { breaking?: CompatibilityOptions } | undefined)
          ?.breaking
      : undefined;
  const project = context.projectName
    ? (context.projectGraph?.nodes[context.projectName]?.data.metadata?.protobuf
        ?.breaking as CompatibilityOptions | undefined)
    : undefined;
  let resolved: CompatibilityOptions = {};
  for (const layer of [workspace, project, options]) {
    if (!layer) continue;
    if (
      layer.baselineFile !== undefined &&
      (layer.against !== undefined ||
        layer.baselineEntry !== undefined ||
        layer.renames !== undefined)
    ) {
      throw new Error(
        'Use baselineFile alone or choose a Git baseline with against, baselineEntry, and renames.',
      );
    }
    if (layer.baselineFile !== undefined) {
      delete resolved.against;
      delete resolved.baselineEntry;
      delete resolved.renames;
    }
    if (layer.against !== undefined) delete resolved.baselineFile;
    resolved = { ...resolved, ...layer };
  }
  if (
    resolved.baselineFile !== undefined &&
    (resolved.baselineEntry !== undefined || resolved.renames !== undefined)
  ) {
    throw new Error(
      'Use baselineFile alone or choose a Git baseline with against, baselineEntry, and renames.',
    );
  }
  return resolved;
}

export default async function breaking(
  options: CompatibilityOptions,
  context: ExecutorContext,
) {
  const report = reportFor(context);
  report.revision = tryGitRevision(context.root);
  try {
    options = resolveOptions(options, context);
    report.baseline = options.baselineFile ?? options.against ?? 'origin/main';
    const input = currentInput(context);
    recordBuf(context.root, report);
    withStaging((cwd) => {
      if (options.baselineFile !== undefined) {
        report.baseline = stageArtifact(
          context.root,
          options.baselineFile,
          cwd,
        );
      } else {
        const snapshot = resolveGitSnapshot(context.root, report.baseline);
        report.baseline = snapshot.sha;
        const historical = historicalInventory(snapshot);
        if (!context.projectGraph) throw new Error('Missing Nx project graph.');
        const current = currentInventory(context.projectGraph);
        const { renamedFrom, missing } = compareInventories(
          historical,
          current,
          options.renames,
        );
        const oldName = renamedFrom.get(report.project) ?? report.project;
        const oldRoot = historical.get(oldName);
        if (!oldRoot) {
          if (
            options.onMissingBaseline === 'skip-new' &&
            missing.length === 0 &&
            current.has(report.project) &&
            options.baselineEntry === undefined
          ) {
            report.status = 'skipped-new';
            return;
          }
          throw new Error(
            `Missing baseline for "${report.project}". Check check-deletions, supply an explicit rename or supply a trusted baselineFile.${missing.length ? ' Missing historical contracts: ' + missing.join(', ') : ''}`,
          );
        }
        if (
          options.baselineEntry !== undefined &&
          relativePath(options.baselineEntry, 'baselineEntry') !== oldRoot
        ) {
          throw new Error(
            `baselineEntry does not match historical project "${oldName}" at "${oldRoot}". Check the tracked declaration or use baselineFile.`,
          );
        }
        if (!checkPolicy(snapshot, oldRoot, input.config, report)) return;
        buildHistoricalImage(context.root, cwd, snapshot, oldRoot);
      }
      copyFileSync(input.image, join(cwd, 'current.binpb'));
      copyFileSync(input.config, join(cwd, 'buf.yaml'));
      compareImages(
        context.root,
        cwd,
        'current.binpb',
        'baseline.binpb',
        'buf.yaml',
        report,
      );
    });
  } catch (cause) {
    errorFinding(report, cause);
  }
  return emitReport(report, options, context.root);
}
