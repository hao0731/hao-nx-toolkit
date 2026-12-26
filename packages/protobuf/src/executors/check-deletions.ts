import type { CustomHasher, ExecutorContext } from '@nx/devkit';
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
import {
  compareImages,
  emitReport,
  errorFinding,
  invokeBuf,
  recordBuf,
  reportFor,
  withStaging,
  type CompatibilityOptions,
  type Report,
} from './compatibility';
import { resolveBreakingOptions } from './breaking';
import { contractContext, safePath } from './contract';
import { assertGovernanceTarget } from '../config/contract-inputs';

type GovernanceOptions = Pick<
  CompatibilityOptions,
  'against' | 'renames' | 'format' | 'reportFile'
>;

export const hashCheckDeletions: CustomHasher = (task, context) => {
  const { project, target } = task.target;
  const definition =
    context.projectGraph.nodes[project]?.data.targets?.[target];
  assertGovernanceTarget(`${project}:${target}`, {
    ...definition,
    cache: task.cache || definition?.cache,
    continuous: task.continuous || definition?.continuous,
  });
  const { env } = context as typeof context & { env?: NodeJS.ProcessEnv };
  return context.hasher.hashTask(task, context.taskGraph, env ?? process.env);
};

export default async function checkDeletions(
  options: GovernanceOptions,
  context: ExecutorContext,
) {
  const project = context.projectName ?? 'protobuf-governance';
  const target = context.targetName ?? 'check-deletions';
  const definition =
    context.target ??
    context.projectGraph?.nodes[project]?.data.targets?.[target];
  if (definition) assertGovernanceTarget(`${project}:${target}`, definition);
  const report = reportFor(context);
  report.revision = tryGitRevision(context.root);
  report.baseline = options.against ?? 'origin/main';
  try {
    if (!context.projectGraph) throw new Error('Missing Nx project graph.');
    const snapshot = resolveGitSnapshot(context.root, report.baseline);
    report.baseline = snapshot.sha;
    const historical = historicalInventory(snapshot);
    const current = currentInventory(context.projectGraph);
    const scope = changedInventoryScope(snapshot, context.root);
    if (scope) {
      report.status = 'review-required';
      report.findings.push({
        ruleId: 'PROTOBUF_SCOPE_CHANGED',
        classification: 'review-required',
        action: 'fail',
        severity: 'error',
        location: scope,
        message:
          'Protobuf scan or ignore settings changed. Review the inventory scope independently.',
      });
    }
    const { renamedFrom, missing } = compareInventories(
      historical,
      current,
      options.renames,
    );
    if (missing.length) {
      if (report.status === 'pass') report.status = 'breaking';
      for (const name of missing) {
        report.findings.push({
          ruleId: 'PROTOBUF_CONTRACT_REMOVED',
          classification: 'breaking',
          action: 'fail',
          severity: 'error',
          location: historical.get(name) ?? name,
          message: `Protobuf contract "${name}" disappeared. Restore its declaration or map it with renames and verify its compatibility.`,
        });
      }
    }
    for (const [name, root] of current) {
      const renamed = renamedFrom.has(name);
      const oldRoot = historical.get(renamedFrom.get(name) ?? name);
      if (!oldRoot) continue;
      const config = safePath(context.root, root + '/buf.yaml');
      const item: Report = {
        ...report,
        project: name,
        policy: { mode: 'enforce' },
        status: 'pass',
        findings: [],
      };
      if (checkPolicy(snapshot, oldRoot, config, item) && renamed) {
        const contract = { ...context, projectName: name };
        const { policy } = resolveBreakingOptions({}, contract);
        item.policy.mode = policy?.mode ?? 'enforce';
        recordBuf(context.root, report);
        withStaging((cwd) => {
          buildHistoricalImage(context.root, cwd, snapshot, oldRoot);
          const currentImage = join(cwd, 'current.binpb');
          const { cwd: currentWorkspace } = contractContext(contract);
          const built = invokeBuf(context.root, currentWorkspace, [
            'build',
            '--output',
            currentImage,
          ]);
          if (built.status !== 0)
            throw new Error(
              `Cannot build renamed Protobuf contract "${name}". ${built.stderr || built.stdout}`.trim(),
            );
          copyFileSync(config, join(cwd, 'buf.yaml'));
          compareImages(
            context.root,
            cwd,
            'current.binpb',
            'baseline.binpb',
            'buf.yaml',
            item,
          );
        });
      }
      if (item.status !== 'pass') {
        if (report.status === 'pass' || item.status === 'review-required')
          report.status = item.status;
        report.findings.push(
          ...item.findings.map((finding) => ({
            ...finding,
            project: name,
            policy: item.policy,
            location: name + ':' + finding.location,
          })),
        );
      }
    }
  } catch (cause) {
    errorFinding(report, cause);
  }
  return emitReport(report, options, context.root);
}
