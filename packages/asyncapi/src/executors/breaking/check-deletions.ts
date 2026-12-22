import type { CustomHasher, PromiseExecutor } from '@nx/devkit';
import { createHash } from 'node:crypto';
import { buildComparisonBundle } from '../../baseline/bundle';
import { compareBundles } from '../../baseline/compare';
import { checkHistory } from '../../baseline/policy';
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
    options = resolveBreakingOptions(
      command,
      ...asyncApiBreakingDefaults(context),
    );
    if (options.baselineFile || options.baselineEntry)
      throw new Error(
        'check-deletions requires a Git baseline. Use --against.',
      );
    const history = checkHistory(
      context,
      options.against ?? 'origin/main',
      options.renames ?? {},
    );
    report.baseline = { kind: 'git', identifier: history.git.sha };
    report.revision = createHash('sha256')
      .update(JSON.stringify([...history.current]))
      .digest('hex');
    report.findings = history.findings;
    if (history.renamedFrom.size) {
      report.toolVersions.parser = resolveAsyncApiTool(
        context.root,
        '@asyncapi/parser',
      ).version;
      report.toolVersions.bundler = resolveAsyncApiTool(
        context.root,
        '@asyncapi/bundler',
      ).version;
    }
    for (const [name, oldName] of history.renamedFrom) {
      const old = history.historical.get(oldName);
      const current = history.current.get(name);
      if (!old || !current) throw new Error('Invalid AsyncAPI rename: ' + name);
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
      report.findings.push(
        ...compareBundles(before, after).map((finding) => ({
          ...finding,
          location: '/projects/' + name + finding.location,
        })),
      );
    }
    finishReport(report);
  } catch (error) {
    recordFailure(report, error);
  }
  await emitReport(context.root, report, options.format, options.reportFile);
  return { success: report.status === 'pass' };
};

export default checkDeletions;
