import type { CustomHasher, PromiseExecutor } from '@nx/devkit';
import { createHash } from 'node:crypto';
import { buildComparisonBundle } from '../../baseline/bundle';
import { readOverride, resolveComparisonEngine } from '../../baseline/compare';
import { reviewBreakingSettings } from '../../baseline/governance/settings';
import { checkHistory } from '../../baseline/policy';
import { historicalBreakingPolicy } from '../../baseline/historical-breaking-policy';
import { assertGovernanceTarget } from '../../config/contract-targets';
import { readWorkspaceFile } from '../../config/files';
import { resolveAsyncApiTool } from '../../tools/resolve';
import { emitReport, finishReport, recordFailure, startReport } from './report';
import { resolveBreakingOptions, type BreakingOptions } from './options';
import { asyncApiBreakingDefaults } from './settings';

export const hashCheckDeletions: CustomHasher = (task, context) => {
  const { project, target } = task.target;
  const definition =
    context.projectGraph.nodes[project]?.data.targets?.[target];
  assertGovernanceTarget(project, target, {
    cache: task.cache || definition?.cache,
    continuous: task.continuous || definition?.continuous,
  });
  const { env } = context as typeof context & { env?: NodeJS.ProcessEnv };
  return context.hasher.hashTask(task, context.taskGraph, env ?? process.env);
};

const checkDeletions: PromiseExecutor<BreakingOptions> = async (
  command,
  context,
) => {
  const project = context.projectName ?? 'asyncapi-governance';
  const target = context.targetName ?? 'check-deletions';
  const definition =
    context.target ??
    context.projectGraph?.nodes[project]?.data.targets?.[target];
  if (definition) assertGovernanceTarget(project, target, definition);
  const report = startReport(project);
  let options = command;
  try {
    const resolved = resolveBreakingOptions(
      command,
      ...asyncApiBreakingDefaults(context),
    );
    options = resolved;
    report.policy = resolved.policy;
    if (options.baselineFile || options.baselineEntry)
      throw new Error(
        'check-deletions requires a Git baseline. Use --against.',
      );
    const ref = options.against ?? 'origin/main';
    report.baseline = { kind: 'git', identifier: ref };
    const history = checkHistory(context, ref, options.renames ?? {});
    report.baseline = { kind: 'git', identifier: history.git.sha };
    report.revision = createHash('sha256')
      .update(JSON.stringify([...history.current]))
      .digest('hex');
    report.findings = history.findings;
    let fromHistory: ReturnType<typeof historicalBreakingPolicy> | undefined;
    if (report.policy.source === 'baseline') {
      fromHistory = historicalBreakingPolicy(history);
      Object.assign(report, fromHistory());
    }
    report.findings.push(...reviewBreakingSettings(history, context, command));
    if (history.renamedFrom.size) {
      report.projectPolicies = [];
      report.toolVersions.parser = resolveAsyncApiTool(
        context.root,
        '@asyncapi/parser',
      ).version;
      report.toolVersions.bundler = resolveAsyncApiTool(
        context.root,
        '@asyncapi/bundler',
      ).version;
      const engine = resolveComparisonEngine(context.root);
      report.engine.version = engine.version;
      for (const [name, oldName] of history.renamedFrom) {
        const old = history.historical.get(oldName);
        const current = history.current.get(name);
        if (!old || !current)
          throw new Error('Invalid AsyncAPI rename: ' + name);
        const renameOptions = resolveBreakingOptions(
          command,
          ...asyncApiBreakingDefaults(context, name),
        );
        const projectPolicy =
          renameOptions.policy.source === 'baseline'
            ? (fromHistory ??= historicalBreakingPolicy(history))(oldName)
            : { policy: renameOptions.policy };
        report.projectPolicies.push({ project: name, ...projectPolicy });
        const override = readOverride(context.root, renameOptions.overrideFile);
        const before = await buildComparisonBundle(
          context.root,
          old.entry,
          history.read,
        );
        const after = await buildComparisonBundle(
          context.root,
          current.entry,
          (path) => readWorkspaceFile(context.root, path),
        );
        const args = [
          before,
          after,
          projectPolicy.policy,
          override,
          renameOptions.payloadAnalyzer === 'none' ? null : undefined,
        ] as const;
        const comparison = renameOptions.shadow
          ? engine.compareWithPreview(...args)
          : { findings: engine.compare(...args), preview: undefined };
        report.findings.push(
          ...comparison.findings.map((finding) => ({
            ...finding,
            location: '/projects/' + name + finding.location,
            project: name,
            ...projectPolicy,
          })),
        );
        if (comparison.preview)
          (report.shadow ??= []).push(
            ...comparison.preview.map((row) => ({ ...row, project: name })),
          );
      }
    }
    finishReport(report);
  } catch (error) {
    recordFailure(report, error);
  }
  await emitReport(context, report, options.format, options.reportFile);
  return { success: report.success };
};

export default checkDeletions;
