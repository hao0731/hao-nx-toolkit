import { execa } from 'execa';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const packageRoot = new URL('../../../packages/asyncapi/', import.meta.url);
const workspaceHelper = new URL(
  '../../../tools/asyncapi-benchmark/workspace.mjs',
  import.meta.url,
);

type Schema = Record<string, unknown>;
type Direction = 'receive' | 'send';
type Finding = {
  classification: string;
  action: string;
  ruleId?: string;
  schemaPath?: string;
  direction?: Direction;
  operation?: string;
  semanticResult?: string;
  counterexample?: unknown;
  counterexampleReason?: string;
};
type Case = {
  id: string;
  direction: Direction;
  before: Schema;
  after: Schema;
  field?: 'payload' | 'headers';
};
type Mode = 'artifact' | 'rename' | 'warning';

function contract(cases: Case[], side: 'before' | 'after') {
  return {
    asyncapi: '3.0.0',
    info: { title: 'Counterexample fixtures', version: '1.0.0' },
    channels: Object.fromEntries(
      cases.map(({ id, field = 'payload', ...schemas }) => [
        id,
        { address: id, messages: { event: { [field]: schemas[side] } } },
      ]),
    ),
    operations: Object.fromEntries(
      cases.map(({ id, direction }) => [
        id,
        { action: direction, channel: { $ref: '#/channels/' + id } },
      ]),
    ),
  };
}

async function installedComparison(
  cases: Case[],
  mode: Mode,
  inspect: (
    rows: { id: string; findings: Finding[] }[],
    valid: (schema: Schema, example: unknown) => boolean,
    warning?: { decision: string; success: boolean },
    text?: string,
  ) => void,
) {
  const temporary = await mkdtemp(join(tmpdir(), 'asyncapi-counterexamples-'));
  try {
    const archive = join(temporary, 'asyncapi.tgz');
    await execa('pnpm', ['pack', '--out', archive], { cwd: packageRoot });
    const { withInstalledWorkspace, comparePair } = await import(
      workspaceHelper.href
    );
    await withInstalledWorkspace(
      {
        reference: archive,
        nxVersion: process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0',
      },
      async (workspace: {
        nx(args: string[]): Promise<{ stdout: string }>;
        Ajv: new () => {
          validate(schema: Schema, value: unknown): boolean;
        };
      }) => {
        const rows = cases.map(({ id, direction }) => ({
          id,
          direction,
          operation: id,
          channel: id,
        }));
        let text: string | undefined;
        const comparisonWorkspace = {
          ...workspace,
          async nx(args: string[]) {
            if (
              mode !== 'rename' ||
              !args.includes('asyncapi-governance:check-deletions')
            ) {
              return workspace.nx(args);
            }
            // The saved report is always JSON, even when the CLI prints text.
            try {
              const result = await workspace.nx(
                args.map((argument) =>
                  argument === '--format=json' ? '--format=text' : argument,
                ),
              );
              text = result.stdout;
              return result;
            } catch (error) {
              if (
                error &&
                typeof error === 'object' &&
                'stdout' in error &&
                typeof error.stdout === 'string'
              )
                text = error.stdout;
              throw error;
            }
          },
        };
        const results = await comparePair(
          comparisonWorkspace,
          {
            before: contract(cases, 'before'),
            after: contract(cases, 'after'),
            rows,
          },
          [mode === 'warning' ? 'artifact' : mode],
        );
        const ajv = new workspace.Ajv();
        const valid = (schema: Schema, example: unknown) =>
          ajv.validate(schema, example);
        if (mode !== 'warning') {
          inspect(results.rows, valid, undefined, text);
          return;
        }
        const { stdout } = await workspace.nx([
          'run',
          'compatibility-events:breaking',
          '--baselineFile=baseline.yaml',
          '--format=json',
          '--skipNxCache',
          '--output-style=static',
          '--policy.mode=warn',
          '--policy.unclassified=warn',
        ]);
        const start = stdout.indexOf('{\n  "protocol": "asyncapi"');
        const end = stdout.indexOf('\n}', start);
        expect(start).toBeGreaterThanOrEqual(0);
        const report: {
          decision: string;
          success: boolean;
          findings: Finding[];
        } = JSON.parse(stdout.slice(start, end + 2));
        inspect(
          rows.map(({ id }) => ({
            id,
            findings: report.findings.filter(
              ({ operation }) => operation === id,
            ),
          })),
          valid,
          report,
        );
      },
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function payment(maximum: number) {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      id: { type: 'string', minLength: 1 },
      amount: { type: 'integer', maximum },
    },
    required: ['id', 'amount'],
  };
}

it('reports a complete baseline-valid payment rejected by a receiver’s new limit', async () => {
  const before = payment(10000);
  const after = payment(5000);
  await installedComparison(
    [{ id: 'payment', direction: 'receive', before, after }],
    'artifact',
    ([row], valid) => {
      const finding = row.findings.find(
        ({ schemaPath }) => schemaPath === '/properties/amount/maximum',
      );
      expect(finding).toMatchObject({
        classification: 'breaking',
        action: 'fail',
        ruleId: 'payload-numeric-constraint-changed',
        direction: 'receive',
        operation: 'payment',
        messageName: 'event',
        changedConstraint: { before: 10000, after: 5000 },
      });
      expect(valid(before, finding?.counterexample)).toBe(true);
      expect(valid(after, finding?.counterexample)).toBe(false);
    },
  );
}, 120_000);

it('reports a current-valid enum expansion for a sender in a verified rename', async () => {
  const before = {
    type: 'array',
    items: { type: 'string', enum: ['pending'] },
  };
  const after = {
    type: 'array',
    items: { type: 'string', enum: ['pending', 'cancelled'] },
  };
  await installedComparison(
    [{ id: 'status', direction: 'send', before, after }],
    'rename',
    ([row], valid, _, text) => {
      const finding = row.findings.find(
        ({ schemaPath }) => schemaPath === '/items/enum',
      );
      expect(finding).toMatchObject({
        classification: 'breaking',
        action: 'fail',
        ruleId: 'payload-enum-changed',
        direction: 'send',
        operation: 'status',
        messageName: 'event',
        changedConstraint: {
          before: ['pending'],
          after: ['pending', 'cancelled'],
        },
      });
      expect(finding?.counterexample).toContain('cancelled');
      expect(valid(after, finding?.counterexample)).toBe(true);
      expect(valid(before, finding?.counterexample)).toBe(false);
      expect(text).toContain('payload-enum-changed');
      expect(text).toContain('status send event /items/enum');
      expect(text).toContain(
        'Constraint changed from ["pending"] to ["pending","cancelled"].',
      );
      expect(text).toContain(
        'Validated counterexample (current accepts, baseline rejects) ["cancelled"]',
      );
    },
  );
}, 120_000);

it('finds a baseline-valid example for a type restriction inside nested message headers', async () => {
  function headers(type: 'string' | 'integer') {
    return {
      type: 'object',
      properties: {
        delivery: {
          type: 'object',
          properties: {
            token: { type },
            attempts: { type: 'integer', minimum: 10 },
          },
          required: ['token', 'attempts'],
        },
      },
      required: ['delivery'],
    };
  }
  const before = headers('string');
  const after = headers('integer');
  await installedComparison(
    [{ id: 'delivery', direction: 'receive', before, after, field: 'headers' }],
    'artifact',
    ([row], valid) => {
      const finding = row.findings.find(
        ({ schemaPath }) =>
          schemaPath === '/properties/delivery/properties/token/type',
      );
      expect(finding).toMatchObject({
        classification: 'breaking',
        direction: 'receive',
        ruleId: 'message-headers-type-changed',
        changedConstraint: { before: 'string', after: 'integer' },
      });
      expect(valid(before, finding?.counterexample)).toBe(true);
      expect(valid(after, finding?.counterexample)).toBe(false);
    },
  );
}, 120_000);

it('reports a formerly accepted string above a receiver’s reduced maximum length', async () => {
  const before = { type: 'string', maxLength: 10 };
  const after = { type: 'string', maxLength: 5 };
  await installedComparison(
    [{ id: 'label', direction: 'receive', before, after }],
    'artifact',
    ([row], valid) => {
      const finding = row.findings.find(
        ({ schemaPath }) => schemaPath === '/maxLength',
      );
      expect(finding).toMatchObject({
        classification: 'breaking',
        ruleId: 'payload-string-constraint-changed',
        changedConstraint: { before: 10, after: 5 },
      });
      expect(valid(before, finding?.counterexample)).toBe(true);
      expect(valid(after, finding?.counterexample)).toBe(false);
    },
  );
}, 120_000);

it('omits a newly required field while satisfying the old minimum property count', async () => {
  function schema(required: string[]) {
    return {
      type: 'array',
      items: {
        type: 'object',
        minProperties: 2,
        additionalProperties: false,
        properties: {
          id: { type: 'string', enum: ['invoice'] },
          token: { type: 'string' },
          note: { type: 'string', minLength: 1 },
        },
        required,
      },
    };
  }
  const before = schema(['id']);
  const after = schema(['id', 'token']);
  await installedComparison(
    [{ id: 'invoice', direction: 'receive', before, after }],
    'artifact',
    ([row], valid) => {
      const finding = row.findings.find(
        ({ schemaPath }) => schemaPath === '/items/required',
      );
      expect(finding).toMatchObject({
        classification: 'breaking',
        ruleId: 'payload-required-changed',
        changedConstraint: { before: ['id'], after: ['id', 'token'] },
      });
      expect(valid(before, finding?.counterexample)).toBe(true);
      expect(valid(after, finding?.counterexample)).toBe(false);
    },
  );
}, 120_000);

it('keeps a proven break and an unresolved edit distinct when warning policy permits both', async () => {
  await installedComparison(
    [
      {
        id: 'oversized',
        direction: 'receive',
        before: { type: 'string', minLength: 3000 },
        after: { type: 'string', minLength: 3000, maxLength: 2000 },
      },
      {
        id: 'pattern',
        direction: 'receive',
        before: { type: 'string', pattern: '^a$' },
        after: { type: 'string', pattern: '^b$' },
      },
    ],
    'warning',
    ([oversized, pattern], _, report) => {
      expect(report).toMatchObject({ decision: 'warn', success: true });
      const proven = oversized.findings.find(
        ({ schemaPath }) => schemaPath === '/maxLength',
      );
      expect(proven).toMatchObject({
        classification: 'breaking',
        action: 'warn',
        semanticResult: 'incompatible',
        counterexampleReason: expect.stringMatching(/could be validated/),
      });
      expect(proven).not.toHaveProperty('counterexample');
      const unresolved = pattern.findings.find(
        ({ schemaPath }) => schemaPath === '/pattern',
      );
      expect(unresolved).toMatchObject({
        classification: 'unclassified',
        action: 'warn',
        semanticResult: 'unknown',
        counterexampleReason: expect.stringMatching(/unresolved/),
      });
      expect(unresolved).not.toHaveProperty('counterexample');
    },
  );
}, 120_000);
