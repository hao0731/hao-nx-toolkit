import type { ExecutorContext } from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveAsyncApiTool } from '../../tools/resolve';
import { toolVersions } from '../../tools/versions';
import breaking from './breaking';
import checkDeletions from './check-deletions';
import type { BreakingOptions } from './options';

vi.mock('../../tools/resolve');

const diff = vi.fn();
const plugin = '@hao-nx-toolkit/asyncapi';
const bundleOutput = 'dist/contracts/orders/asyncapi.yaml';
const schemaType = '/channels/orders/messages/order/payload/type';
let root: string;
let context: ExecutorContext;

function write(relative: string, value: unknown) {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

function document(payload: Record<string, unknown>) {
  return {
    asyncapi: '3.0.0',
    info: { title: 'Orders', version: '1.0.0' },
    channels: {
      orders: { address: 'orders', messages: { order: { payload } } },
    },
    operations: {
      receiveOrder: {
        action: 'receive',
        channel: { $ref: '#/channels/orders' },
      },
    },
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'asyncapi-shadow-'));
  write('nx.json', { plugins: [plugin] });
  const project = {
    root: 'contracts/orders',
    metadata: { asyncapi: { entry: 'asyncapi.json' } },
    targets: {
      bundle: {
        executor: plugin + ':bundle',
        outputs: ['{workspaceRoot}/' + bundleOutput],
        options: { output: bundleOutput },
      },
    },
  };
  context = {
    root,
    cwd: root,
    projectName: 'orders',
    targetName: 'breaking',
    isVerbose: false,
    nxJsonConfiguration: {},
    projectsConfigurations: { version: 2, projects: { orders: project } },
    projectGraph: {
      nodes: { orders: { name: 'orders', type: 'lib', data: project } },
      dependencies: {},
    },
  };
  diff.mockReset();
  vi.mocked(resolveAsyncApiTool).mockImplementation((_, tool) => {
    const load = () => {
      if (tool === '@asyncapi/diff') return { diff };
      if (tool === '@asyncapi/bundler')
        return ([source]: string[]) => ({
          yml: () => readFileSync(source, 'utf8'),
        });
      if (tool !== '@asyncapi/parser')
        throw new Error('Unexpected tool ' + tool);
      // Preserve fixture references at the parser boundary. These integration
      // tests exercise options, evidence, report serialization and task results.
      return {
        Parser: class {
          parse(text: string) {
            return { document: { json: () => JSON.parse(text) } };
          }
        },
      };
    };
    return {
      version: toolVersions[tool],
      load,
      bin: () => {
        throw new Error('Unexpected binary request');
      },
    };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function commitBaseline(name: string, baseline: unknown) {
  write('contracts/orders/project.json', {
    name,
    metadata: { asyncapi: { entry: 'asyncapi.json' } },
  });
  write('contracts/orders/asyncapi.json', baseline);
  const git = (...argv: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        '-c',
        'commit.gpgsign=false',
        ...argv,
      ],
      { cwd: root, encoding: 'utf8' },
    ).trim();
  git('init', '--quiet');
  git('add', 'nx.json', 'contracts');
  git('commit', '--quiet', '-m', 'Establish contract baseline');
  return git('rev-parse', 'HEAD');
}

async function run(options: BreakingOptions, executor = breaking) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const result = await executor({ format: 'json', ...options }, context);
    return {
      result,
      report: JSON.parse(String(log.mock.calls.at(-1)?.[0])),
    };
  } finally {
    log.mockRestore();
  }
}

it('keeps a saved-bundle override warning while previewing a type break', async () => {
  write('archived.yaml', document({ type: 'string' }));
  write(bundleOutput, document({ type: 'integer' }));
  write('rules.json', {
    [schemaType]: {
      add: 'unclassified',
      remove: 'unclassified',
      edit: 'unclassified',
    },
  });
  diff.mockImplementation((_, __, { override }) => ({
    getOutput: () => ({
      changes: [
        {
          path: schemaType,
          action: 'edit',
          type: override?.[schemaType]?.edit ?? 'unclassified',
          before: 'string',
          after: 'integer',
        },
      ],
    }),
  }));
  const options = {
    baselineFile: 'archived.yaml',
    overrideFile: 'rules.json',
    policy: { unclassified: 'warn' },
  } as const;
  const standard = await run(options);
  const preview = await run({ ...options, shadow: true });
  expect(standard.result).toEqual({ success: true });
  expect(standard.report).toMatchObject({
    decision: 'warn',
    findings: [
      {
        classificationSource: 'override',
        classification: 'unclassified',
        action: 'warn',
      },
    ],
  });
  expect(standard.report).not.toHaveProperty('shadow');
  expect(preview.result).toEqual(standard.result);
  const { shadow, ...activeReport } = preview.report;
  expect(activeReport).toEqual(standard.report);
  expect(shadow).toMatchObject([
    {
      project: 'orders',
      operation: 'receiveOrder',
      direction: 'receive',
      schemaPath: '/type',
      active: [{ classification: 'unclassified', action: 'warn' }],
      proposed: { classification: 'breaking', action: 'fail' },
      native: [{ path: schemaType, overrideClassification: 'unclassified' }],
    },
  ]);
});

it('uses the same pinned Git baseline for active and preview decisions', async () => {
  const against = commitBaseline('orders', document({ type: 'string' }));
  write(bundleOutput, document({ type: 'integer' }));
  diff.mockReturnValue({ getOutput: () => ({ changes: [] }) });

  const standard = await run({ against });
  const preview = await run({ against, shadow: true });

  const { shadow, ...activeReport } = preview.report;
  expect(activeReport).toEqual(standard.report);
  expect(standard.result).toEqual({ success: true });
  expect(preview.result).toEqual(standard.result);
  expect(activeReport.baseline).toMatchObject({
    kind: 'git',
    identifier: against,
  });
  expect(shadow).toMatchObject([
    {
      active: [],
      native: [],
      proposed: { classification: 'breaking', action: 'fail' },
      schemaPath: '/type',
      operation: 'receiveOrder',
    },
  ]);
});

it('reports both directions once for a verified rename with aliased native edits', async () => {
  const shared = (values: string[]) => {
    const value = document({ $ref: '#/components/schemas/Order' });
    return {
      ...value,
      operations: {
        ...value.operations,
        sendOrder: {
          ...value.operations.receiveOrder,
          action: 'send',
        },
      },
      components: { schemas: { Order: { type: 'string', enum: values } } },
    };
  };
  const against = commitBaseline('orders-v1', shared(['placed']));
  write('contracts/orders/asyncapi.json', shared(['placed', 'cancelled']));
  const edits = [
    '/channels/orders/messages/order/payload/enum/1',
    '/operations/receiveOrder/channel/messages/order/payload/enum/1',
    '/components/schemas/Order/enum/1',
  ];
  diff.mockReturnValue({
    getOutput: () => ({
      changes: edits.map((path) => ({
        path,
        type: 'unclassified',
        action: 'add',
        after: 'cancelled',
      })),
    }),
  });
  context.projectName = 'asyncapi-governance';
  context.targetName = 'check-deletions';
  const options = { against, renames: { 'orders-v1': 'orders' } };
  const standard = await run(options, checkDeletions);
  const preview = await run({ ...options, shadow: true }, checkDeletions);

  expect(preview.result).toEqual(standard.result);
  const { shadow, ...activeReport } = preview.report;
  expect(activeReport).toEqual(standard.report);
  expect(activeReport.findings).not.toContainEqual(
    expect.objectContaining({ ruleId: 'contract-removed' }),
  );
  expect(shadow).toHaveLength(2);
  expect(shadow).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        project: 'orders',
        operation: 'receiveOrder',
        direction: 'receive',
        schemaPath: '/enum',
        proposed: { classification: 'non-breaking', action: 'pass' },
      }),
      expect.objectContaining({
        project: 'orders',
        operation: 'sendOrder',
        direction: 'send',
        schemaPath: '/enum',
        proposed: { classification: 'breaking', action: 'fail' },
      }),
    ]),
  );
});

it('explains both decisions in text when active analysis is disabled', async () => {
  write('archived.yaml', document({ type: 'string' }));
  write(bundleOutput, document({ type: 'integer' }));
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [
        {
          path: schemaType,
          action: 'edit',
          type: 'non-breaking',
          before: 'string',
          after: 'integer',
        },
      ],
    }),
  });
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

  const result = await breaking(
    {
      baselineFile: 'archived.yaml',
      payloadAnalyzer: 'none',
      shadow: true,
    },
    context,
  );

  expect(result).toEqual({ success: true });
  expect(log).toHaveBeenCalledWith(expect.stringContaining('decision: pass'));
  expect(log).toHaveBeenCalledWith(
    expect.stringMatching(
      /\[shadow\].*orders.*receiveOrder.*receive.*\/type.*active non-breaking\/pass.*proposed breaking\/fail.*native non-breaking edit .*\/payload\/type.*string.*integer/,
    ),
  );
});

it('fails and leaves out preview results for a malformed saved bundle in warning mode', async () => {
  write(bundleOutput, document({ type: 'integer' }));
  writeFileSync(join(root, 'archived.yaml'), 'invalid: [');
  const { result, report } = await run({
    baselineFile: 'archived.yaml',
    shadow: true,
    policy: { mode: 'warn' },
  });
  expect(result).toEqual({ success: false });
  expect(report).toMatchObject({
    status: 'error',
    decision: 'fail',
    findings: [
      {
        ruleId: 'comparison-error',
        message: expect.stringContaining('archived.yaml'),
      },
    ],
  });
  expect(report).not.toHaveProperty('shadow');
  expect(diff).not.toHaveBeenCalled();
});

it('keeps native comparison execution failures blocking during a preview', async () => {
  write('archived.yaml', document({ type: 'string' }));
  write(bundleOutput, document({ type: 'integer' }));
  diff.mockImplementation(() => {
    throw new Error('Fixture native failure');
  });
  const { result, report } = await run({
    baselineFile: 'archived.yaml',
    shadow: true,
    policy: { mode: 'warn' },
  });
  expect(result).toEqual({ success: false });
  expect(report).toMatchObject({
    status: 'error',
    decision: 'fail',
    findings: [
      {
        classification: 'error',
        message: expect.stringContaining('Fixture native failure'),
      },
    ],
  });
  expect(report).not.toHaveProperty('shadow');
});

it('lets a developer turn off workspace-configured shadow mode for a normal run', async () => {
  write('nx.json', {
    plugins: [{ plugin, options: { breaking: { shadow: true } } }],
  });
  write('archived.yaml', document({ type: 'string' }));
  write(bundleOutput, document({ type: 'integer' }));
  diff.mockReturnValue({ getOutput: () => ({ changes: [] }) });

  const preview = await run({ baselineFile: 'archived.yaml' });
  const standard = await run({ baselineFile: 'archived.yaml', shadow: false });
  expect(preview.report.shadow).toHaveLength(1);
  expect(standard.report).not.toHaveProperty('shadow');
  expect(standard.result).toEqual(preview.result);
});

it('keeps a removed contract blocking under the governance warning policy', async () => {
  const against = commitBaseline(
    'orders-deleted',
    document({ type: 'string' }),
  );
  context.projectName = 'asyncapi-governance';
  context.targetName = 'check-deletions';

  const { result, report } = await run(
    {
      against,
      shadow: true,
      policy: { mode: 'warn' },
    },
    checkDeletions,
  );
  expect(result).toEqual({ success: false });
  expect(report).toMatchObject({
    decision: 'fail',
    findings: [
      { ruleId: 'contract-removed', location: '/projects/orders-deleted' },
    ],
  });
  expect(report).not.toHaveProperty('shadow');
});
