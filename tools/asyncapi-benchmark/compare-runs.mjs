import { isDeepStrictEqual } from 'node:util';

const key = ({ id, mode }) => id + '@' + mode;
const judgments = ({
  semantic,
  semanticEvidence,
  native,
  effective,
  policyDecision,
}) => ({ semantic, semanticEvidence, native, effective, policyDecision });

function index(report) {
  if (!Array.isArray(report.rows) || !report.rows.length)
    throw new Error('Report has no observations.');
  const index = new Map(report.rows.map((row) => [key(row), row]));
  if (index.size !== report.rows.length)
    throw new Error('Report has duplicate observations.');
  return index;
}

export function compareRuns(before, after) {
  if (
    !before.fingerprint ||
    before.fingerprint !== after.fingerprint ||
    before.corpus !== after.corpus ||
    before.selection !== after.selection
  ) {
    throw new Error('Cannot compare reports with different corpus inputs.');
  }
  const previous = index(before);
  const next = index(after);
  if (previous.size !== next.size)
    throw new Error('Reports do not measure the same case/mode pairs.');
  const changes = [];
  for (const [id, old] of previous) {
    const current = next.get(id);
    if (current?.expected !== old.expected)
      throw new Error('Different case expectation for ' + id);
    if (!isDeepStrictEqual(judgments(old), judgments(current))) {
      const regression =
        (old.effective === old.expected &&
          current.effective !== current.expected) ||
        (current.expected === 'breaking' &&
          old.policyDecision === 'fail' &&
          current.policyDecision !== 'fail');
      changes.push({
        id: old.id,
        mode: old.mode,
        before: old,
        after: current,
        regression,
      });
    }
  }
  const inventoryAndPolicyChanges = Object.keys(before.details).flatMap(
    (mode) => {
      const context = ({
        inventory,
        policy,
        projectPolicies,
        decision,
        status,
        success,
      }) => ({ inventory, policy, projectPolicies, decision, status, success });
      const summarize = (details) =>
        details.comparisons
          ? Object.fromEntries(
              Object.entries(details.comparisons).map(([name, entry]) => [
                name,
                context(entry),
              ]),
            )
          : context(details);
      const old = summarize(before.details[mode]);
      const next = summarize(after.details[mode]);
      return isDeepStrictEqual(old, next)
        ? []
        : [{ mode, before: old, after: next }];
    },
  );
  return {
    corpus: before.corpus,
    fingerprint: before.fingerprint,
    before: {
      versions: before.versions,
      capabilities: before.capabilities,
      configuration: before.configuration,
    },
    after: {
      versions: after.versions,
      capabilities: after.capabilities,
      configuration: after.configuration,
    },
    environmentChanges: {
      capabilities: !isDeepStrictEqual(before.capabilities, after.capabilities),
      configuration: !isDeepStrictEqual(
        before.configuration,
        after.configuration,
      ),
      tools: !isDeepStrictEqual(before.versions.tools, after.versions.tools),
    },
    changedCaseIds: [...new Set(changes.map(({ id }) => id))],
    changedEffectiveCaseIds: [
      ...new Set(
        changes
          .filter(
            ({ before, after }) =>
              before.effective !== after.effective ||
              before.policyDecision !== after.policyDecision,
          )
          .map(({ id }) => id),
      ),
    ],
    regressionCaseIds: [
      ...new Set(
        changes.filter(({ regression }) => regression).map(({ id }) => id),
      ),
    ],
    changes,
    inventoryAndPolicyChanges,
  };
}
