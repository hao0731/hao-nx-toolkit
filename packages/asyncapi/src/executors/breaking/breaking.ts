import type { PromiseExecutor } from '@nx/devkit';
import { createHash } from 'node:crypto';
import { compareBundles } from '../../baseline/compare';
import { readWorkspaceFile } from '../../config/files';
import { collectLocalDocuments } from '../../config/sources';
import { resolveAsyncApiContract } from '../../devkit';
import { validateContractFilePath } from '../../generators/paths';
import { validateDocument } from '../../tools/parser';
import { resolveAsyncApiTool } from '../../tools/resolve';
import { emitReport, finishReport, recordFailure, startReport } from './report';
import { buildComparisonBundle } from '../../baseline/bundle';
import { checkHistory } from '../../baseline/policy';
import { resolveBreakingOptions, type BreakingOptions } from './options';
import { asyncApiBreakingDefaults } from './settings';

export async function validatedBundle(root: string, file: string) {
  const path = validateContractFilePath(file);
  const text = readWorkspaceFile(root, path);
  if (text === null)
    throw new Error(
      `Missing AsyncAPI bundle "${path}". Supply a trusted self-contained YAML or JSON bundle.`,
    );
  collectLocalDocuments(path, (pathToRead) => {
    if (pathToRead === path) return text;
    throw new Error(
      `AsyncAPI bundle "${path}" has an external reference "${pathToRead}". Supply a self-contained bundle.`,
    );
  });
  await validateDocument(root, path, text);
  return text;
}

const breaking: PromiseExecutor<BreakingOptions> = async (command, context) => {
  const root = context.root;
  const project = context.projectName ?? '';
  const report = startReport(project);
  let options = command;
  try {
    options = resolveBreakingOptions(
      command,
      ...asyncApiBreakingDefaults(context),
    );
    const { bundle } = resolveAsyncApiContract(context.projectGraph, project);
    report.toolVersions.parser = resolveAsyncApiTool(
      root,
      '@asyncapi/parser',
    ).version;
    const current = await validatedBundle(root, bundle.output);
    report.revision = createHash('sha256').update(current).digest('hex');
    if (options.baselineFile) {
      report.baseline = { kind: 'artifact', identifier: options.baselineFile };
      const historical = await validatedBundle(root, options.baselineFile);
      report.findings = compareBundles(historical, current);
      finishReport(report);
    } else {
      const history = checkHistory(
        context,
        options.against ?? 'origin/main',
        options.renames ?? {},
      );
      if (!history.current.has(project))
        throw new Error(
          `"${project}" is outside the current managed AsyncAPI inventory.`,
        );
      const historicalName = history.renamedFrom.get(project) ?? project;
      const match = history.historical.get(historicalName);
      report.baseline = { kind: 'git', identifier: history.git.sha };
      report.findings = history.findings;
      if (!match && !options.baselineEntry) {
        if (options.onMissingBaseline !== 'skip-new')
          throw new Error(
            `No historical AsyncAPI contract named "${historicalName}" at ${history.git.sha}. Set baselineEntry or provide a trusted baselineFile.`,
          );
        finishReport(report);
        if (report.status === 'pass') report.status = 'skipped-new';
      } else {
        const entry = options.baselineEntry ?? match?.entry;
        if (!entry) throw new Error('The baseline has no AsyncAPI entry.');
        report.baseline.entry = entry;
        report.toolVersions.bundler = resolveAsyncApiTool(
          root,
          '@asyncapi/bundler',
        ).version;
        const historical = await buildComparisonBundle(
          root,
          entry,
          history.read,
        );
        report.findings.push(...compareBundles(historical, current));
        finishReport(report);
      }
    }
  } catch (error) {
    recordFailure(report, error);
  }
  await emitReport(root, report, options.format, options.reportFile);
  return {
    success: report.status === 'pass' || report.status === 'skipped-new',
  };
};

export default breaking;
