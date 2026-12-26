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
  codegenProjectFiles,
  workspaceProtobufRegistration,
} from '../config/plugin';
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

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readOptions(value: unknown, label: string): CompatibilityOptions {
  if (value === undefined) return {};
  if (!isObject(value)) throw new Error(`${label} must be an object.`);
  const { format, onMissingBaseline, policy, renames } = value;
  for (const key of [
    'against',
    'baselineEntry',
    'baselineFile',
    'reportFile',
  ]) {
    if (
      value[key] !== undefined &&
      (typeof value[key] !== 'string' || !value[key].trim())
    ) {
      throw new Error(`${label}.${key} must be a nonempty string.`);
    }
  }
  if (format !== undefined && format !== 'text' && format !== 'json') {
    throw new Error(`${label}.format must be text or json.`);
  }
  if (
    onMissingBaseline !== undefined &&
    onMissingBaseline !== 'fail' &&
    onMissingBaseline !== 'skip-new'
  ) {
    throw new Error(`${label}.onMissingBaseline must be fail or skip-new.`);
  }
  if (
    renames !== undefined &&
    (!isObject(renames) ||
      Object.values(renames).some((name) => typeof name !== 'string'))
  ) {
    throw new Error(
      `${label}.renames must map historical contract names to current contract names.`,
    );
  }
  if (policy !== undefined) {
    if (!isObject(policy))
      throw new Error(`${label}.policy must be an object.`);
    const { mode } = policy;
    if (mode !== undefined && mode !== 'enforce' && mode !== 'warn') {
      throw new Error(`${label}.policy.mode must be enforce or warn.`);
    }
    if (Object.keys(policy).some((key) => key !== 'mode')) {
      throw new Error(`${label}.policy accepts only mode.`);
    }
  }
  return value as CompatibilityOptions;
}

export function resolveBreakingOptions(
  options: CompatibilityOptions,
  context: ExecutorContext,
): CompatibilityOptions {
  const projectData = context.projectName
    ? context.projectGraph?.nodes[context.projectName]?.data
    : undefined;
  const plugin =
    projectData &&
    workspaceProtobufRegistration(
      context.nxJsonConfiguration,
      projectData.root,
      codegenProjectFiles(context.root, projectData.root),
    );
  const workspace =
    typeof plugin === 'object'
      ? (plugin.options as { breaking?: unknown } | undefined)?.breaking
      : undefined;
  const project = projectData?.metadata?.protobuf?.breaking;
  let resolved: CompatibilityOptions = {};
  for (const [value, label] of [
    [workspace, 'Protobuf plugin options.breaking'],
    [project, 'metadata.protobuf.breaking'],
    [options, 'Protobuf breaking target options'],
  ] as const) {
    const layer = readOptions(value, label);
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
    resolved = {
      ...resolved,
      ...layer,
      policy: { ...resolved.policy, ...layer.policy },
    };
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
  report.baseline = options.baselineFile ?? options.against ?? 'origin/main';
  try {
    options = resolveBreakingOptions(options, context);
    report.baseline = options.baselineFile ?? options.against ?? 'origin/main';
    report.policy.mode = options.policy?.mode ?? 'enforce';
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
