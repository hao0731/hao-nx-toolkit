const countRate = (amount, total) => (total ? amount / total : null);

function observationId({ id, mode }) {
  return [id, mode].filter(Boolean).join('@');
}

const hasAttributableFinding = ({ effectiveEvidence }) =>
  effectiveEvidence !== 'no-attributable-finding';

function summarize(rows) {
  const ids = (predicate) => rows.filter(predicate).map(({ id }) => id);
  const unsafePasses = ids(
    ({ expected, policyDecision }) =>
      expected === 'breaking' && ['pass', 'warn'].includes(policyDecision),
  );
  const falseAlarms = ids(
    ({ expected, effective }) =>
      expected === 'compatible' && effective === 'breaking',
  );
  const knownBreaksClassifiedCompatible = ids(
    ({ expected, effective }) =>
      expected === 'breaking' && effective === 'compatible',
  );
  const unresolvedPasses = ids(
    ({ expected, policyDecision }) =>
      expected === 'review' && ['pass', 'warn'].includes(policyDecision),
  );
  const knownBreaks = ids(({ expected }) => expected === 'breaking').length;
  const knownCompatible = ids(
    ({ expected }) => expected === 'compatible',
  ).length;
  const reviews = ids(({ effective }) => effective === 'review').length;
  const automaticDecisions = ids(
    (row) =>
      hasAttributableFinding(row) &&
      (row.effective === 'breaking' || row.effective === 'compatible'),
  ).length;
  const incorrectVerdicts = rows
    .filter(({ effective, expected }) => effective !== expected)
    .map(observationId);
  return {
    cases: rows.length,
    knownBreaks,
    knownCompatible,
    knownUnresolved: rows.length - knownBreaks - knownCompatible,
    confirmedBreaks: ids(
      ({ expected, effective }) =>
        expected === 'breaking' && effective === 'breaking',
    ).length,
    reviews,
    automaticDecisions,
    noAttributableFinding: ids((row) => !hasAttributableFinding(row)),
    unsafePasses,
    unsafePassRate: countRate(unsafePasses.length, knownBreaks),
    falseAlarms,
    falseAlarmRate: countRate(falseAlarms.length, knownCompatible),
    knownBreaksClassifiedCompatible,
    unresolvedPasses,
    automaticDecisionRate: countRate(automaticDecisions, rows.length),
    reviewRate: countRate(reviews, rows.length),
    incorrectVerdicts,
  };
}

function grouped(rows, key) {
  const values = [...new Set(rows.map((row) => row[key]))].sort();
  return Object.fromEntries(
    values.map((value) => [
      value,
      summarize(rows.filter((row) => row[key] === value)),
    ]),
  );
}

export function score({ corpus, rows }) {
  if (!Array.isArray(rows) || !rows.length)
    throw new Error('The report has no benchmark observations.');

  const allowed = new Set(['breaking', 'compatible', 'review']);
  if (
    rows.some(
      ({ id, expected, effective, policyDecision }) =>
        typeof id !== 'string' ||
        !allowed.has(expected) ||
        !allowed.has(effective) ||
        !['pass', 'warn', 'fail'].includes(policyDecision),
    )
  )
    throw new Error(
      'The report contains an invalid case, verdict or policy decision.',
    );
  const all = summarize(rows);
  const required = rows.filter(
    ({ supportedExpectation }) => supportedExpectation === true,
  );
  const byCohort = grouped(rows, 'cohort');
  return {
    corpus,
    all,
    byCohort,
    byDirection: grouped(rows, 'direction'),
    byCohortAndDirection: Object.fromEntries(
      Object.keys(byCohort).map((cohort) => [
        cohort,
        grouped(
          rows.filter((row) => row.cohort === cohort),
          'direction',
        ),
      ]),
    ),
    byMode: grouped(rows, 'mode'),
    targets: {
      supportedExpectations: required.length
        ? required.every(
            (row) =>
              hasAttributableFinding(row) && row.expected === row.effective,
          )
        : null,
      zeroKnownBreaksClassifiedCompatible:
        all.knownBreaksClassifiedCompatible.length === 0,
      zeroUnresolvedPasses: all.unresolvedPasses.length === 0,
      compatibleFalseAlarmsBelowTwoPercent:
        all.falseAlarmRate === null ? null : all.falseAlarmRate < 0.02,
      commonAutomaticDecisionsAtLeast95Percent: byCohort.common
        ? byCohort.common.automaticDecisionRate >= 0.95
        : null,
      overallAutomaticDecisionsAtLeast85Percent:
        all.automaticDecisionRate >= 0.85,
    },
  };
}
