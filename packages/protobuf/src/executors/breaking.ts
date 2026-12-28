import type { ExecutorContext } from '@nx/devkit';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveGitSnapshot, tryGitRevision } from '../baseline/git';
import {
  changedInventoryScope,
  compareInventories,
  currentInventory,
  historicalInventory,
} from '../baseline/inventory';
import { buildHistoricalImage, checkPolicy } from '../baseline/image';
import { resolveHistoricalPolicies } from '../baseline/policy';
import {
  assertBaselinePolicyOptions,
  isObject,
  readPolicy,
  readPolicySource,
} from '../config/breaking-policy';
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

function readOptions(value: unknown, label: string): CompatibilityOptions {
  if (value === undefined) return {};
  if (!isObject(value)) throw new Error(`${label} must be an object.`);
  const { format, onMissingBaseline, renames } = value;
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
  const layers = [
    [workspace, 'Protobuf plugin options.breaking'],
    [project, 'metadata.protobuf.breaking'],
    [options, 'Protobuf breaking target options'],
  ] as const;
  const source =
    readPolicySource(options.policy, layers[2][1]) ??
    readPolicySource(
      isObject(project) ? project.policy : undefined,
      layers[1][1],
    ) ??
    readPolicySource(
      isObject(workspace) ? workspace.policy : undefined,
      layers[0][1],
    ) ??
    'current';
  let resolved: CompatibilityOptions = {};
  for (const [value, label] of layers) {
    const layer = readOptions(value, label);
    if (source === 'current') readPolicy(layer.policy, label);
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
      policy:
        source === 'baseline'
          ? { source }
          : { ...resolved.policy, ...layer.policy, source },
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
  if (source === 'baseline') {
    readPolicy(options.policy, layers[2][1]);
    assertBaselinePolicyOptions(options.policy, resolved.baselineFile);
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
    const source = options.policy?.source ?? 'current';
    report.policy.source = source;
    if (source === 'current')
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
        const inventory = historicalInventory(snapshot);
        const historical = inventory.projects;
        const historicalPolicies =
          source === 'baseline'
            ? resolveHistoricalPolicies(snapshot.sha, inventory)
            : undefined;
        if (!context.projectGraph) throw new Error('Missing Nx project graph.');
        const current = currentInventory(context.projectGraph);
        const { renamedFrom, missing } = compareInventories(
          historical,
          current,
          options.renames,
        );
        const oldName = renamedFrom.get(report.project) ?? report.project;
        const oldRoot = historical.get(oldName)?.root;
        if (!oldRoot) {
          const skipNew = options.onMissingBaseline === 'skip-new';
          const newContract =
            missing.length === 0 &&
            current.has(report.project) &&
            options.baselineEntry === undefined;
          if (source === 'baseline' && newContract) {
            const scope = changedInventoryScope(snapshot, context.root);
            if (!scope) {
              report.policyOrigin = {
                revision: snapshot.sha,
                fields: { mode: 'default' },
                reason: 'new-project',
              };
            } else if (skipNew) {
              throw new Error(
                `Cannot skip a new Protobuf contract when scan or ignore settings changed in "${scope}". Review the inventory with check-deletions.`,
              );
            }
          }
          if (skipNew && newContract) {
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
        Object.assign(report, historicalPolicies?.get(oldName));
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
