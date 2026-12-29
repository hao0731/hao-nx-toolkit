import type { ExecutorContext } from '@nx/devkit';
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readWorkspaceFile } from '../config/files';
import { parseAsyncApiPluginOptions } from '../config/plugin';
import { collectRulesets } from '../config/rulesets';
import type { Finding } from './compare';
import { resolveGitBaseline } from './git';
import {
  compareInventories,
  currentInventory,
  historicalInventory,
  workspaceRegistration,
} from './inventory';

function lintPolicy(
  entry: string | undefined,
  read: Parameters<typeof collectRulesets>[1],
) {
  if (!entry) return { complete: true, documents: new Map<string, string>() };
  const { complete, documents } = collectRulesets(entry, read, (cause) => {
    throw cause;
  });
  // Compare local dependencies relative to the entry so a move with unchanged
  // rules and references can retain its policy.
  const directory = posix.dirname(entry);
  return {
    complete,
    documents: new Map(
      [...documents].map(([path, source]) => [
        posix.relative(directory, path),
        source,
      ]),
    ),
  };
}

export function checkHistory(
  context: ExecutorContext,
  ref: string,
  renames: Record<string, string>,
) {
  const git = resolveGitBaseline(context.root, ref);
  const historical = historicalInventory(git);
  const current = currentInventory(context);
  const findings: Finding[] = [];
  const { renamedFrom, missing } = compareInventories(
    historical.inventory,
    current,
    renames,
  );
  for (const name of missing) {
    findings.push({
      ruleId: 'contract-removed',
      severity: 'breaking',
      classification: 'breaking',
      action: 'fail',
      location: '/projects/' + name,
      message: `Managed AsyncAPI contract "${name}" disappeared from the inventory. Restore it or provide a verified one-to-one rename.`,
    });
  }
  const currentRegistration = workspaceRegistration(context.root);
  const governance =
    typeof currentRegistration === 'object'
      ? parseAsyncApiPluginOptions(currentRegistration.options).breaking
          ?.governance
      : undefined;
  const scope = (value: typeof currentRegistration) =>
    typeof value === 'object'
      ? [value.include ?? [], value.exclude ?? []]
      : [[], []];
  const gitRead = (path: string) => git.read(path)?.toString('utf8') ?? null;
  if (
    !isDeepStrictEqual(
      scope(historical.registration),
      scope(currentRegistration),
    ) ||
    (historical.registration &&
      ['.gitignore', '.nxignore'].some(
        (file) => gitRead(file) !== readWorkspaceFile(context.root, file),
      ))
  ) {
    findings.push({
      ruleId: 'inventory-scope-changed',
      severity: 'review-required',
      classification: 'review-required',
      action: 'fail',
      location: '/nx.json/plugins',
      message:
        'AsyncAPI scan scope or workspace ignore rules changed. Review the inventory boundary.',
    });
  }
  for (const [name, next] of current) {
    const previous = historical.inventory.get(renamedFrom.get(name) ?? name);
    if (!previous) continue;
    const oldPolicy = lintPolicy(previous.ruleset, gitRead);
    const newPolicy = lintPolicy(next.ruleset, (path) =>
      readWorkspaceFile(context.root, path),
    );
    const location = '/projects/' + name + '/ruleset';
    if (!isDeepStrictEqual(oldPolicy.documents, newPolicy.documents)) {
      findings.push({
        ruleId: 'lint-policy-changed',
        severity: 'review-required',
        classification: 'review-required',
        action: 'fail',
        location,
        message:
          'The AsyncAPI ruleset or a local extension changed. Review the new lint policy.',
      });
    } else if (!oldPolicy.complete || !newPolicy.complete) {
      findings.push({
        ruleId: 'lint-policy-unverifiable',
        severity: 'review-required',
        classification: 'review-required',
        action: governance?.lintPolicyUnverifiable ?? 'fail',
        location,
        message:
          'The AsyncAPI ruleset has dependencies that cannot be compared from Git and the workspace. Review the lint policy.',
      });
    }
  }
  return {
    git,
    historical: historical.inventory,
    registration: historical.registration,
    breakingSettings: historical.breakingSettings,
    current,
    renamedFrom,
    missing,
    findings,
    read: gitRead,
  };
}
