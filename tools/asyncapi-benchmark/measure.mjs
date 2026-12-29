import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { auditClaims } from './audit.mjs';
import { cases, corpusId, makePair } from './corpus.mjs';
import { externalCaseIds, readExternalPairs } from './external-cases.mjs';
import { parity } from './observations.mjs';
import { score } from './score.mjs';
import { comparePair, withInstalledWorkspace } from './workspace.mjs';

export async function measure({
  reference,
  revision,
  nxVersion,
  selection,
  repeat,
}) {
  if (
    selection &&
    !cases.some(({ id }) => id === selection) &&
    !externalCaseIds.includes(selection)
  ) {
    throw new Error('No matching corpus case ' + selection);
  }
  return withInstalledWorkspace({ reference, nxVersion }, async (workspace) => {
    const entries = cases.filter(({ id }) => !selection || selection === id);
    const pairs = await readExternalPairs(workspace.parseYaml, selection);
    if (entries.length) pairs.unshift(['synthetic', makePair(entries)]);
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify(
          pairs.map(([name, pair]) => [
            name,
            {
              ...pair,
              payloads: [...pair.payloads],
            },
          ]),
        ),
      )
      .digest('hex');
    async function runOnce() {
      const comparisons = [];
      for (const [name, pair] of pairs) {
        comparisons.push([name, await comparePair(workspace, pair)]);
      }
      const rows = comparisons.flatMap(([, result]) => result.rows);
      const details = Object.fromEntries(
        ['git', 'artifact', 'rename'].map((mode) => [
          mode,
          {
            comparisons: Object.fromEntries(
              comparisons.map(([name, result]) => [name, result.details[mode]]),
            ),
          },
        ]),
      );
      return { rows, details };
    }
    const measured = await runOnce();
    const stability = {
      requestedRuns: repeat,
      comparedRuns: 0,
      changedCaseIds: [],
    };
    for (let iteration = 1; iteration < repeat; iteration++) {
      const rerun = await runOnce();
      stability.comparedRuns++;
      const signature = ({ semantic, native, effective, policyDecision }) => ({
        semantic,
        native,
        effective,
        policyDecision,
      });
      for (let i = 0; i < measured.rows.length; i++) {
        const row = measured.rows[i];
        if (!isDeepStrictEqual(signature(row), signature(rerun.rows[i]))) {
          stability.changedCaseIds.push(row.id);
        }
      }
      for (const [mode, { comparisons }] of Object.entries(measured.details)) {
        for (const [name, { status, decision, success }] of Object.entries(
          comparisons,
        )) {
          const replay = rerun.details[mode].comparisons[name];
          if (
            status !== replay.status ||
            decision !== replay.decision ||
            success !== replay.success
          ) {
            stability.changedCaseIds.push(`${name}@${mode}`);
          }
        }
      }
    }
    stability.changedCaseIds = [...new Set(stability.changedCaseIds)];
    const capabilities = workspace.capabilities;
    const output = {
      corpus: corpusId,
      selection: selection ?? 'all',
      fingerprint,
      versions: { revision, reference, ...workspace.versions },
      capabilities,
      unavailableCapabilities: Object.keys(capabilities).filter(
        (key) => !capabilities[key],
      ),
      configuration: {
        policy: { mode: 'enforce', unclassified: 'error' },
        shadow: capabilities.shadow,
      },
      ...measured,
      baselineParity: parity(measured.rows),
      stability,
    };
    const payloads = new Map(pairs.flatMap(([, pair]) => [...pair.payloads]));
    const generatedChecks = auditClaims(workspace.Ajv, output.rows, payloads);
    const metrics = score(output);
    const targets = {
      ...metrics.targets,
      noUnattributedBlockingFindings: Object.values(measured.details).every(
        ({ comparisons }) =>
          Object.values(comparisons).every(
            ({ unattributed }) =>
              !unattributed.some(({ action }) => action === 'fail'),
          ),
      ),
      noGeneratedCounterexamples: generatedChecks.some(
        ({ testedSourceValues }) => testedSourceValues > 0,
      )
        ? !generatedChecks.some(({ outcome }) => outcome === 'counterexample')
        : null,
      repeatable: repeat > 1 ? stability.changedCaseIds.length === 0 : null,
    };
    return { ...output, metrics: { ...metrics, targets }, generatedChecks };
  });
}
