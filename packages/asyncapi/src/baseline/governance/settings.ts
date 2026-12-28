import type { ExecutorContext } from '@nx/devkit';
import { readWorkspaceFile } from '../../config/files';
import { parseAsyncApiPluginOptions } from '../../config/plugin';
import {
  resolveBreakingOptions,
  type BreakingDefaults,
  type BreakingOptions,
} from '../../executors/breaking/options';
import { asyncApiBreakingDefaults } from '../../executors/breaking/settings';
import type { Finding } from '../compare';
import { builtinPayloadAnalyzer } from '../payload-analyzer';
import { pointer } from '../pointer';
import type { checkHistory } from '../policy';
import { readNativeOverride, type NativeOverride } from './override';

function selection(layer: BreakingDefaults): BreakingDefaults {
  const { value } = layer;
  if (value === undefined) return layer;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('AsyncAPI breaking configuration must be an object.');
  const { payloadAnalyzer, overrideFile } = value as BreakingOptions;
  return {
    ...layer,
    value: {
      ...(payloadAnalyzer === undefined ? {} : { payloadAnalyzer }),
      ...(overrideFile === undefined ? {} : { overrideFile }),
    },
  };
}

function selectedSettings(
  command: BreakingOptions,
  ...layers: BreakingDefaults[]
) {
  return resolveBreakingOptions(
    selection({ value: command }).value as BreakingOptions,
    ...layers.map(selection),
  );
}

export function reviewBreakingSettings(
  history: ReturnType<typeof checkHistory>,
  context: ExecutorContext,
  command: BreakingOptions,
  commandProject?: string,
): Finding[] {
  // The independent inventory check applies a CLI analyzer selection to every
  // project. The project executor applies it only to the project being run.
  const findings: Finding[] = [];
  const { git, registration } = history;
  const readCurrent = (path: string) => readWorkspaceFile(context.root, path);
  const workspace = {
    value:
      typeof registration === 'object'
        ? parseAsyncApiPluginOptions(registration.options).breaking
        : undefined,
  };
  for (const name of history.current.keys()) {
    const oldName = history.renamedFrom.get(name) ?? name;
    const previous = history.breakingSettings.get(oldName);
    if (!previous) continue;
    const identity =
      oldName === name ? `"${name}"` : `"${oldName}" → "${name}"`;
    const location = '/projects' + pointer(name);
    let before: ReturnType<typeof selectedSettings>;
    let beforeRules: NativeOverride | undefined;
    try {
      if (previous.legacy.length > 1)
        throw new Error('Duplicate legacy breaking settings.');
      before = selectedSettings(
        {},
        workspace,
        ...[previous.legacy[0], previous.nested].map((value) => ({
          value,
          root: previous.root,
        })),
      );
      beforeRules = readNativeOverride(before.overrideFile, history.read);
    } catch (cause) {
      throw new Error(
        `Invalid historical AsyncAPI settings for ${identity} at ${git.sha}: ${String(cause)}`,
        { cause },
      );
    }
    const after = selectedSettings(
      commandProject === undefined || commandProject === name
        ? { payloadAnalyzer: command.payloadAnalyzer }
        : {},
      ...asyncApiBreakingDefaults(context, name),
    );
    const afterRules = readNativeOverride(after.overrideFile, readCurrent);
    const oldAnalyzer = before.payloadAnalyzer ?? 'builtin';
    const newAnalyzer = after.payloadAnalyzer ?? 'builtin';
    const oldVersion =
      oldAnalyzer === 'none' ? 'disabled' : 'historical version unavailable';
    const newVersion =
      newAnalyzer === 'none'
        ? 'disabled'
        : `version ${builtinPayloadAnalyzer.version}`;
    const analyzerVersions = `Baseline analyzer ${oldAnalyzer} (${oldVersion}). Current analyzer ${newAnalyzer} (${newVersion}).`;
    if (oldAnalyzer !== newAnalyzer) {
      findings.push({
        ruleId: 'payload-analyzer-changed',
        severity: 'review-required',
        classification: 'review-required',
        action: 'fail',
        location: location + '/payloadAnalyzer',
        project: name,
        before: oldAnalyzer,
        after: newAnalyzer,
        message: `AsyncAPI project ${identity} at baseline ${git.sha} changed payloadAnalyzer from ${oldAnalyzer} (${oldVersion}) to ${newAnalyzer} (${newVersion}). Review the analyzer selection.`,
      });
    }
    const patterns = new Set([
      ...Object.keys(beforeRules ?? {}),
      ...Object.keys(afterRules ?? {}),
    ]);
    for (const pattern of [...patterns].sort()) {
      for (const action of ['add', 'remove', 'edit'] as const) {
        const oldRule = beforeRules?.[pattern]?.[action] ?? null;
        const newRule = afterRules?.[pattern]?.[action] ?? null;
        if (oldRule === newRule) continue;
        findings.push({
          ruleId: 'override-rule-changed',
          severity: 'review-required',
          classification: 'review-required',
          action: 'fail',
          location:
            location + '/overrideFile' + pointer(pattern) + '/' + action,
          project: name,
          before: oldRule,
          after: newRule,
          message: `AsyncAPI project ${identity} at baseline ${git.sha} changed override rule "${pattern}" for ${action} from ${oldRule ?? 'absent'} to ${newRule ?? 'absent'}. ${analyzerVersions}`,
        });
      }
    }
  }
  return findings;
}
