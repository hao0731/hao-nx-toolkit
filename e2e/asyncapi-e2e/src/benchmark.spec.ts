import { execa } from 'execa';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(
  new URL('../../../tools/asyncapi-benchmark/cli.mjs', import.meta.url),
);

async function benchmark(args: string[]) {
  const result = await execa(process.execPath, [runner, ...args]);
  return JSON.parse(result.stdout);
}

it('counts unsafe passes and false alarms separately from blocked review', async () => {
  const root = await mkdtemp(join(tmpdir(), 'asyncapi-score-'));
  try {
    const input = join(root, 'report.json');
    const rows = [
      ['accepted-break', 'breaking', 'compatible', 'pass'],
      ['found-break', 'breaking', 'breaking', 'fail'],
      ['false-alarm', 'compatible', 'breaking', 'fail'],
      ['compatible-review', 'compatible', 'review', 'fail'],
      ['uncertainty', 'review', 'review', 'fail'],
    ].map(([id, expected, effective, policyDecision]) => ({
      id,
      expected,
      effective,
      policyDecision,
      cohort: 'common',
      direction: 'send',
      mode: 'git',
    }));
    await writeFile(input, JSON.stringify({ corpus: 'reference', rows }));
    const parsed = await benchmark(['score', input]);
    expect(parsed.all).toMatchObject({
      cases: 5,
      knownBreaks: 2,
      knownCompatible: 2,
      unsafePasses: ['accepted-break'],
      falseAlarms: ['false-alarm'],
      confirmedBreaks: 1,
      reviews: 2,
      automaticDecisions: 3,
      reviewRate: 2 / 5,
      automaticDecisionRate: 3 / 5,
    });
    expect(parsed.byDirection.send).toEqual(parsed.all);
    expect(parsed.byCohort.common).toEqual(parsed.all);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('compares a referenced enum with installed Nx across Git, artifact and rename', async () => {
  const root = await mkdtemp(join(tmpdir(), 'asyncapi-benchmark-e2e-'));
  const packageRoot = fileURLToPath(
    new URL('../../../packages/asyncapi/', import.meta.url),
  );
  try {
    const archive = join(root, 'asyncapi.tgz');
    await execa('pnpm', ['pack', '--out', archive], { cwd: packageRoot });
    const report = await benchmark([
      'run',
      '--package',
      archive,
      '--revision',
      'local-e2e',
      '--case',
      'shared-enum',
      '--repeat',
      '2',
      '--nx-version',
      process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0',
    ]);
    expect(report.corpus).toMatch(/^asyncapi-v3-/);
    expect(report.versions).toMatchObject({
      revision: 'local-e2e',
      plugin: expect.any(String),
      nx: expect.any(String),
      tools: { '@asyncapi/diff': expect.any(String) },
    });
    expect(report.rows).toHaveLength(6);
    for (const mode of ['git', 'artifact', 'rename']) {
      expect(
        report.rows.filter((row: { mode: string }) => row.mode === mode),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            direction: 'send',
            expected: 'breaking',
            semantic: 'breaking',
            effective: 'breaking',
            policyDecision: 'fail',
          }),
          expect.objectContaining({
            direction: 'receive',
            expected: 'compatible',
            semantic: 'compatible',
            effective: 'compatible',
            policyDecision: 'pass',
          }),
        ]),
      );
    }
    expect(report.baselineParity).toEqual([]);
    expect(report.stability).toEqual({
      requestedRuns: 2,
      comparedRuns: 1,
      changedCaseIds: [],
    });
    expect(report.generatedChecks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          direction: 'receive',
          mode: 'git',
          outcome: 'no-counterexample',
          testedSourceValues: 1,
        }),
      ]),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);

it('compares identical corpus inputs across revisions while separating inventory changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'asyncapi-compare-'));
  try {
    const row = {
      id: 'selection-send',
      direction: 'send',
      mode: 'rename',
      expected: 'breaking',
      native: 'compatible',
      effective: 'compatible',
      semantic: null,
      semanticEvidence: 'unavailable',
      policyDecision: 'pass',
    };
    const baseline = {
      corpus: 'reference',
      selection: 'all',
      fingerprint: 'same',
      versions: { revision: 'before' },
      capabilities: { shadow: false },
      configuration: { policy: 'enforce' },
      rows: [row],
      details: { rename: { inventory: [], decision: 'pass' } },
    };
    const current = {
      ...baseline,
      versions: { revision: 'after' },
      capabilities: { shadow: true },
      rows: [
        {
          ...row,
          effective: 'breaking',
          semantic: 'breaking',
          semanticEvidence: 'shadow',
          policyDecision: 'fail',
        },
      ],
      details: {
        rename: { inventory: [{ project: 'old' }], decision: 'fail' },
      },
    };
    const before = join(root, 'before.json');
    const after = join(root, 'after.json');
    await writeFile(before, JSON.stringify(baseline));
    await writeFile(after, JSON.stringify(current));
    expect(await benchmark(['compare', before, after])).toMatchObject({
      changedCaseIds: ['selection-send'],
      changes: [
        {
          id: 'selection-send',
          mode: 'rename',
          before: row,
          after: current.rows[0],
        },
      ],
      environmentChanges: { capabilities: true },
      inventoryAndPolicyChanges: [{ mode: 'rename' }],
    });
    await writeFile(
      after,
      JSON.stringify({ ...current, fingerprint: 'different' }),
    );
    await expect(benchmark(['compare', before, after])).rejects.toThrow(
      /different corpus inputs/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('replays a concrete unsafe compatible claim in both directions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'asyncapi-replay-'));
  try {
    const before = {
      type: 'object',
      properties: { amount: { type: 'integer', maximum: 10 } },
      required: ['amount'],
    };
    const after = {
      type: 'object',
      properties: { amount: { type: 'integer', maximum: 5 } },
      required: ['amount'],
    };
    const save = async (name: string, value: unknown) => {
      const file = join(root, name);
      await writeFile(file, JSON.stringify(value));
      return file;
    };
    const receive = await save('receive.json', {
      direction: 'receive',
      source: before,
      target: after,
      example: { amount: 8 },
    });
    const send = await save('send.json', {
      direction: 'send',
      source: after,
      target: before,
      example: { amount: 8 },
    });
    expect(await benchmark(['replay', receive])).toMatchObject({
      sourceValid: true,
      targetValid: false,
      disprovesCompatibility: true,
    });
    expect(await benchmark(['replay', send])).toMatchObject({
      sourceValid: false,
      targetValid: true,
      disprovesCompatibility: false,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it('reports active semantic results independently of overrides or native decisions', async () => {
  const adapter = new URL(
    '../../../tools/asyncapi-benchmark/observations.mjs',
    import.meta.url,
  );
  const { observations } = await import(adapter.href);
  const cases = [
    'override',
    'native-break',
    'native-review',
    'legacy',
    'missing',
  ].map((operation) => ({
    id: operation,
    operation,
    channel: operation,
    direction: 'send',
    expected: 'compatible',
  }));
  const findings = [
    {
      operation: 'override',
      classificationSource: 'override',
      semanticResult: 'incompatible',
      classification: 'non-breaking',
      nativeClassification: 'unclassified',
      action: 'pass',
    },
    {
      operation: 'native-break',
      classificationSource: 'native',
      semanticResult: 'unknown',
      classification: 'breaking',
      nativeClassification: 'breaking',
      action: 'fail',
    },
    {
      operation: 'native-review',
      classificationSource: 'payload-analyzer',
      semanticResult: 'compatible',
      classification: 'unclassified',
      nativeClassification: 'breaking',
      action: 'fail',
    },
    {
      operation: 'legacy',
      classificationSource: 'payload-analyzer',
      classification: 'non-breaking',
      nativeClassification: 'unclassified',
      action: 'pass',
    },
  ];
  const { rows } = observations({ findings }, 'artifact', cases);

  expect(rows).toEqual([
    expect.objectContaining({
      id: 'override',
      semantic: 'breaking',
      semanticEvidence: 'active',
      native: 'review',
      effective: 'compatible',
      policyDecision: 'pass',
    }),
    expect.objectContaining({
      id: 'native-break',
      semantic: 'review',
      semanticEvidence: 'active',
      native: 'breaking',
      effective: 'breaking',
      policyDecision: 'fail',
    }),
    expect.objectContaining({
      id: 'native-review',
      semantic: 'compatible',
      semanticEvidence: 'active',
      native: 'breaking',
      effective: 'review',
      policyDecision: 'fail',
    }),
    expect.objectContaining({
      id: 'legacy',
      semantic: 'compatible',
      semanticEvidence: 'active',
      native: 'review',
      effective: 'compatible',
      policyDecision: 'pass',
    }),
    expect.objectContaining({
      id: 'missing',
      semantic: null,
      semanticEvidence: 'unavailable',
      effectiveEvidence: 'no-attributable-finding',
    }),
  ]);
});

it('keeps unattributed passes out of automatic decisions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'asyncapi-missing-evidence-'));
  try {
    const input = join(root, 'report.json');
    const rows = [
      { id: 'silent-break', expected: 'breaking' },
      { id: 'silent-rewrite', expected: 'compatible' },
    ].map((row) => ({
      ...row,
      mode: 'git',
      direction: 'send',
      cohort: 'common',
      effective: 'compatible',
      effectiveEvidence: 'no-attributable-finding',
      policyDecision: 'pass',
      supportedExpectation: true,
    }));
    await writeFile(input, JSON.stringify({ corpus: 'reference', rows }));
    const measurement = await benchmark(['score', input]);
    expect(measurement.all).toMatchObject({
      cases: 2,
      knownBreaks: 1,
      unsafePasses: ['silent-break'],
      noAttributableFinding: ['silent-break', 'silent-rewrite'],
      automaticDecisions: 0,
      confirmedBreaks: 0,
    });
    expect(measurement.targets.supportedExpectations).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
