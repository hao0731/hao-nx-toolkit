import type { PromiseExecutor } from '@nx/devkit';
import { createHash } from 'node:crypto';
import { readOverride, resolveComparisonEngine } from '../../baseline/compare';
import { readWorkspaceFile } from '../../config/files';
import { collectLocalDocuments } from '../../config/sources';
import { resolveAsyncApiContract } from '../../devkit';
import { validateContractFilePath } from '../../generators/paths';
import { validateDocument } from '../../tools/parser';
import { resolveAsyncApiTool } from '../../tools/resolve';
import { emitReport, finishReport, recordFailure, startReport } from './report';
import { buildComparisonBundle } from '../../baseline/bundle';
import { checkHistory } from '../../baseline/policy';
import { historicalBreakingPolicy } from '../../baseline/historical-breaking-policy';
import { resolveBreakingOptions, type BreakingOptions } from './options';
import { asyncApiBreakingDefaults } from './settings';

async function validatedBundle(root: string, file: string) {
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
  const parsed = await validateDocument(root, path, text);
  return { text, document: parsed.json() };
}

const breaking: PromiseExecutor<BreakingOptions> = async (command, context) => {
  const root = context.root;
  const project = context.projectName ?? '';
  const report = startReport(project);
  let options = command;
  try {
    const resolved = resolveBreakingOptions(
      command,
      ...asyncApiBreakingDefaults(context),
    );
    options = resolved;
    report.policy = resolved.policy;
    const ref = options.against ?? 'origin/main';
    report.baseline = options.baselineFile
      ? { kind: 'artifact', identifier: options.baselineFile }
      : { kind: 'git', identifier: ref };
    const override = readOverride(root, options.overrideFile);
    const { bundle } = resolveAsyncApiContract(context.projectGraph, project);
    report.toolVersions.parser = resolveAsyncApiTool(
      root,
      '@asyncapi/parser',
    ).version;
    const current = await validatedBundle(root, bundle.output);
    report.revision = createHash('sha256').update(current.text).digest('hex');
    if (options.baselineFile) {
      const historical = await validatedBundle(root, options.baselineFile);
      const engine = resolveComparisonEngine(root);
      report.engine.version = engine.version;
      report.findings = engine.compare(
        historical.document,
        current.document,
        report.policy,
        override,
        resolved.payloadAnalyzer === 'none' ? null : undefined,
      );
      finishReport(report);
    } else {
      const history = checkHistory(context, ref, options.renames ?? {});
      if (!history.current.has(project))
        throw new Error(
          `"${project}" is outside the current managed AsyncAPI inventory.`,
        );
      const historicalName = history.renamedFrom.get(project) ?? project;
      const match = history.historical.get(historicalName);
      report.baseline = { kind: 'git', identifier: history.git.sha };
      report.findings = history.findings;
      if (report.policy.source === 'baseline') {
        if (options.baselineEntry && options.baselineEntry !== match?.entry)
          throw new Error(
            'baselineEntry must match the historical AsyncAPI project entry with policy.source=baseline. Use policy.source=current for an independent entry.',
          );
        Object.assign(
          report,
          historicalBreakingPolicy(history)(historicalName),
        );
      }
      if (!match && !options.baselineEntry) {
        if (options.onMissingBaseline !== 'skip-new') {
          const hint =
            report.policy.source === 'baseline'
              ? 'Select a Git baseline with this project or use onMissingBaseline=skip-new for a verified new project.'
              : 'Set baselineEntry or provide a trusted baselineFile.';
          throw new Error(
            `No historical AsyncAPI contract named "${historicalName}" at ${history.git.sha}. ${hint}`,
          );
        }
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
        const engine = resolveComparisonEngine(root);
        report.engine.version = engine.version;
        report.findings.push(
          ...engine.compare(
            historical,
            current.document,
            report.policy,
            override,
            resolved.payloadAnalyzer === 'none' ? null : undefined,
          ),
        );
        finishReport(report);
      }
    }
  } catch (error) {
    recordFailure(report, error);
  }
  await emitReport(context, report, options.format, options.reportFile);
  return { success: report.success };
};

export default breaking;
