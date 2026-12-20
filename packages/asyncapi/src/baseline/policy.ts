import type { ExecutorContext } from '@nx/devkit';
import { isDeepStrictEqual } from 'node:util';
import { readWorkspaceFile } from '../config/files';
import type { Finding } from './compare';
import { resolveGitBaseline } from './git';
import {
  compareInventories,
  currentInventory,
  historicalInventory,
  workspaceRegistration,
} from './inventory';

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
      location: '/projects/' + name,
      message: `Managed AsyncAPI contract "${name}" disappeared from the inventory. Restore it or provide a verified one-to-one rename.`,
    });
  }
  const currentRegistration = workspaceRegistration(context.root);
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
      location: '/nx.json/plugins',
      message:
        'AsyncAPI scan scope or workspace ignore rules changed. Review the inventory boundary.',
    });
  }
  for (const [name, next] of current) {
    const previous = historical.inventory.get(renamedFrom.get(name) ?? name);
    if (!previous) continue;
    const oldRules = previous.ruleset ? gitRead(previous.ruleset) : null;
    const newRules = next.ruleset
      ? readWorkspaceFile(context.root, next.ruleset)
      : null;
    if (
      oldRules !== newRules ||
      Boolean(previous.ruleset) !== Boolean(next.ruleset)
    ) {
      findings.push({
        ruleId: 'lint-policy-changed',
        severity: 'review-required',
        location: '/projects/' + name + '/ruleset',
        message: 'The AsyncAPI ruleset changed. Review the new lint policy.',
      });
    }
  }
  return {
    git,
    historical: historical.inventory,
    current,
    renamedFrom,
    missing,
    findings,
    read: gitRead,
  };
}
