export const modes = ['git', 'artifact', 'rename'];
const labels = new Map([
  ['breaking', 'breaking'],
  ['non-breaking', 'compatible'],
  ['unclassified', 'review'],
  ['review-required', 'review'],
  ['error', 'error'],
]);

const semanticLabels = new Map([
  ['compatible', 'non-breaking'],
  ['incompatible', 'breaking'],
  ['unknown', 'unclassified'],
]);

function activeSemanticLabel({
  semanticResult,
  classificationSource,
  classification,
  ruleId,
}) {
  if (semanticResult !== undefined) return semanticLabels.get(semanticResult);
  if (
    classificationSource === 'payload-analyzer' &&
    ruleId !== 'parser-schema-id-renumbered'
  ) {
    return classification;
  }
  return undefined;
}

function verdict(items) {
  const classified = new Set(
    items.map((classification) => labels.get(classification)),
  );
  return (
    ['error', 'breaking', 'review', 'compatible'].find((kind) =>
      classified.has(kind),
    ) ?? null
  );
}

function matches(finding, row) {
  if (finding.operation) return finding.operation === row.operation;
  const path = finding.path ?? finding.location ?? '';
  const segments = path.replace(/^\/projects\/[^/]+/, '').split('/');
  if (segments[1] === 'operations') return segments[2] === row.operation;
  if (segments[1] === 'channels') return segments[2] === row.channel;
  return (
    segments[1] === 'components' &&
    segments[3] === (row.component ?? row.channel)
  );
}

export function observations(report, mode, rows) {
  const inventory = report.findings.filter(
    ({ path, operation, classificationSource }) =>
      !path && !operation && !classificationSource,
  );
  const observed = [];
  for (const row of rows) {
    const content = report.findings.filter(
      (finding) => !inventory.includes(finding) && matches(finding, row),
    );
    const semantic = (report.shadow ?? []).filter((finding) =>
      matches(finding, row),
    );
    const activeSemantic = content.map(activeSemanticLabel).filter(Boolean);
    const activeNative = content.filter(
      ({ classificationSource }) => classificationSource !== 'payload-analyzer',
    );
    const native = content.flatMap(
      (finding) =>
        finding.nativeEdits ?? (finding.nativeClassification ? [finding] : []),
    );
    const nativeClassifications = [
      ...new Set(
        [
          ...native.filter(({ applicable }) => applicable !== false),
          ...semantic.flatMap((finding) =>
            (finding.native ?? []).filter(
              ({ applicable }) => applicable !== false,
            ),
          ),
        ]
          .map(({ nativeClassification }) => nativeClassification)
          .filter(Boolean),
      ),
    ].sort();
    const nativeVerdict = verdict(
      activeNative.length
        ? activeNative.map(
            ({ nativeClassification, classification }) =>
              nativeClassification ?? classification,
          )
        : nativeClassifications,
    );
    const semanticVerdict = verdict(
      semantic.length
        ? semantic.map((finding) => finding.proposed.classification)
        : activeSemantic,
    );
    observed.push({
      ...row,
      mode,
      semantic: semanticVerdict,
      semanticEvidence: semantic.length
        ? 'shadow'
        : activeSemantic.length
          ? 'active'
          : 'unavailable',
      native: nativeVerdict,
      nativeClassifications,
      engineDisagreement:
        nativeVerdict !== null &&
        semanticVerdict !== null &&
        nativeVerdict !== semanticVerdict,
      effectiveEvidence: content.length
        ? 'findings'
        : 'no-attributable-finding',
      effective:
        verdict(content.map(({ classification }) => classification)) ??
        'compatible',
      policyDecision: content.some(({ action }) => action === 'fail')
        ? 'fail'
        : content.some(({ action }) => action === 'warn')
          ? 'warn'
          : 'pass',
      findings: content,
      preview: semantic,
    });
  }
  return {
    rows: observed,
    details: {
      baseline: report.baseline,
      revision: report.revision,
      engine: report.engine,
      toolVersions: report.toolVersions,
      policy: report.policy,
      projectPolicies: report.projectPolicies,
      decision: report.decision,
      status: report.status,
      success: report.success,
      inventory,
      unattributed: report.findings.filter(
        (finding) =>
          !inventory.includes(finding) &&
          !rows.some((row) => matches(finding, row)),
      ),
    },
  };
}

export function parity(rows) {
  const byId = Map.groupBy(rows, ({ id }) => id);
  return [...byId].flatMap(([id, results]) => {
    if (new Set(results.map(({ effective }) => effective)).size < 2) return [];
    return [
      {
        id,
        verdicts: Object.fromEntries(
          results.map(({ mode, effective }) => [mode, effective]),
        ),
      },
    ];
  });
}
