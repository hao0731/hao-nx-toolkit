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

function commitBaseline(
  name: string,
  baseline: unknown,
  tracked: string[] = [],
) {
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
  git('add', 'nx.json', 'contracts', ...tracked);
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
  expect(standard.result).toEqual({ success: false });
  expect(activeReport.findings).toMatchObject([
    {
      operation: 'receiveOrder',
      direction: 'receive',
      schemaPath: '/type',
      classification: 'breaking',
      action: 'fail',
      nativeEdits: [],
      analyzer: { name: 'builtin' },
    },
  ]);
  expect(preview.result).toEqual(standard.result);
  expect(activeReport.baseline).toMatchObject({
    kind: 'git',
    identifier: against,
  });
  expect(shadow).toMatchObject([
    {
      active: [{ classification: 'breaking', action: 'fail' }],
      native: [],
      proposed: { classification: 'breaking', action: 'fail' },
      schemaPath: '/type',
      operation: 'receiveOrder',
    },
  ]);
});

it('fails a proven semantic break despite a native non-breaking type edit', async () => {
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

  const { result, report } = await run({ baselineFile: 'archived.yaml' });

  expect(result).toEqual({ success: false });
  expect(report.findings).toMatchObject([
    {
      classification: 'breaking',
      action: 'fail',
      operation: 'receiveOrder',
      schemaPath: '/type',
      analyzer: { name: 'builtin' },
      nativeEdits: [
        {
          path: schemaType,
          nativeClassification: 'non-breaking',
          before: 'string',
          after: 'integer',
        },
      ],
    },
  ]);
});

it('requires review when native reports a break and semantic analysis proves compatibility', async () => {
  write('archived.yaml', document({ type: 'string', enum: ['placed'] }));
  write(
    bundleOutput,
    document({ type: 'string', enum: ['placed', 'cancelled'] }),
  );
  const path = '/channels/orders/messages/order/payload/enum/1';
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [{ path, action: 'add', type: 'breaking', after: 'cancelled' }],
    }),
  });

  const { result, report } = await run({ baselineFile: 'archived.yaml' });

  expect(result).toEqual({ success: false });
  expect(report.findings).toMatchObject([
    {
      classification: 'unclassified',
      severity: 'review-required',
      action: 'fail',
      operation: 'receiveOrder',
      schemaPath: '/enum',
      message: expect.stringMatching(/Native.*breaking.*semantic.*compatible/i),
      nativeEdits: [{ path, nativeClassification: 'breaking' }],
      analyzer: { name: 'builtin' },
    },
  ]);
});

it('requires review of an unresolved constraint even with a native non-breaking decision', async () => {
  write('archived.yaml', document({ type: 'string', pattern: '^order-' }));
  write(bundleOutput, document({ type: 'string', pattern: '^invoice-' }));
  const path = '/channels/orders/messages/order/payload/pattern';
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [{ path, action: 'edit', type: 'non-breaking' }],
    }),
  });

  const { result, report } = await run({ baselineFile: 'archived.yaml' });

  expect(result).toEqual({ success: false });
  expect(report.findings).toMatchObject([
    {
      classification: 'unclassified',
      action: 'fail',
      operation: 'receiveOrder',
      direction: 'receive',
      schemaPath: '/pattern',
      semanticResult: 'unknown',
      message: expect.stringContaining('pattern'),
      nativeEdits: [{ path, nativeClassification: 'non-breaking' }],
    },
  ]);
});

// Supplemental decision-table coverage for outcomes already handled by reconciliation.
it.each([
  ['breaking', { type: 'integer' }, 'breaking', false],
  ['breaking', { type: 'string', pattern: '^new' }, 'breaking', false],
  [
    'unclassified',
    { type: 'string', enum: ['old', 'new'] },
    'non-breaking',
    true,
  ],
  [
    'non-breaking',
    { type: 'string', enum: ['old', 'new'] },
    'non-breaking',
    true,
  ],
] as const)(
  'reconciles native %s and revision %j as %s',
  async (type, revision, classification, success) => {
    const field =
      'pattern' in revision ? 'pattern' : 'enum' in revision ? 'enum' : 'type';
    const path =
      field === 'type'
        ? schemaType
        : '/channels/orders/messages/order/payload/' + field;
    write(
      'archived.yaml',
      document(
        field === 'enum'
          ? { type: 'string', enum: ['old'] }
          : { type: 'string' },
      ),
    );
    write(bundleOutput, document(revision));
    diff.mockReturnValue({
      getOutput: () => ({ changes: [{ path, action: 'edit', type }] }),
    });

    const result = await run({ baselineFile: 'archived.yaml' });

    expect(result.result).toEqual({ success });
    expect(result.report.findings).toMatchObject([
      {
        classification,
        operation: 'receiveOrder',
        schemaPath: '/' + field,
        nativeEdits: [{ path, nativeClassification: type }],
      },
    ]);
  },
);

it('retains native unclassified with payloadAnalyzer=none for the same change that normally breaks', async () => {
  write('archived.yaml', document({ type: 'string' }));
  write(bundleOutput, document({ type: 'integer' }));
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [
        {
          path: schemaType,
          action: 'edit',
          type: 'unclassified',
          before: 'string',
          after: 'integer',
        },
      ],
    }),
  });
  const options = { baselineFile: 'archived.yaml' };
  const nativeOnly = await run({ ...options, payloadAnalyzer: 'none' });
  const reconciled = await run(options);

  expect(nativeOnly.result).toEqual({ success: false });
  expect(nativeOnly.report.findings).toMatchObject([
    {
      path: schemaType,
      classification: 'unclassified',
      classificationSource: 'native',
      action: 'fail',
    },
  ]);
  expect(nativeOnly.report.findings[0]).not.toHaveProperty('semanticResult');
  expect(reconciled.result).toEqual({ success: false });
  expect(reconciled.report.findings).toMatchObject([
    {
      operation: 'receiveOrder',
      schemaPath: '/type',
      classification: 'breaking',
      semanticResult: 'incompatible',
      nativeEdits: [{ path: schemaType, nativeClassification: 'unclassified' }],
    },
  ]);
});

it('preserves the same scoped override and both breaks across Git, saved bundles and verified renames', async () => {
  function shared(type: string, address: string) {
    const value = document({ $ref: '#/components/schemas/Order' });
    return {
      ...value,
      channels: {
        orders: {
          address,
          messages: {
            ...value.channels.orders.messages,
            outgoing: value.channels.orders.messages.order,
          },
        },
      },
      operations: {
        receiveOrder: {
          ...value.operations.receiveOrder,
          messages: [{ $ref: '#/channels/orders/messages/order' }],
        },
        sendOrder: {
          ...value.operations.receiveOrder,
          action: 'send',
          messages: [{ $ref: '#/channels/orders/messages/outgoing' }],
        },
      },
      components: { schemas: { Order: { type } } },
    };
  }
  const baseline = shared('string', 'orders');
  const revision = shared('integer', 'orders-v2');
  const overrideFile = 'rules.json';
  const operationAlias = '/operations/receiveOrder/messages/0/payload/type';
  const outgoing = '/channels/orders/messages/outgoing/payload/type';
  const component = '/components/schemas/Order/type';
  const address = '/channels/orders/address';
  write(overrideFile, {
    [operationAlias]: {
      add: 'unclassified',
      remove: 'unclassified',
      edit: 'unclassified',
    },
  });
  write('nx.json', {
    plugins: [{ plugin, options: { breaking: { overrideFile } } }],
  });
  const against = commitBaseline('orders', baseline, [overrideFile]);
  write('archived.yaml', baseline);
  write('contracts/orders/asyncapi.json', revision);
  write(bundleOutput, revision);
  const override = { overrideFile } as const;
  const payloadPaths = [schemaType, operationAlias, outgoing, component];
  diff.mockImplementation((_, __, options) => ({
    getOutput: () => ({
      changes: [
        ...payloadPaths.map((path) => ({
          path,
          action: 'edit',
          type: options.override?.[path]?.edit ?? 'unclassified',
          before: 'string',
          after: 'integer',
        })),
        {
          path: address,
          action: 'edit',
          type: 'breaking',
          before: 'orders',
          after: 'orders-v2',
        },
      ],
    }),
  }));

  const git = await run({ ...override, against });
  const saved = await run({ ...override, baselineFile: 'archived.yaml' });
  const renameBaseline = commitBaseline('orders-v1', baseline, [overrideFile]);
  write('contracts/orders/asyncapi.json', revision);
  context.projectName = 'asyncapi-governance';
  context.targetName = 'check-deletions';
  const renamed = await run(
    {
      ...override,
      against: renameBaseline,
      renames: { 'orders-v1': 'orders' },
    },
    checkDeletions,
  );
  const expected = [
    {
      path: address,
      classification: 'breaking',
      classificationSource: 'native',
      action: 'fail',
    },
    {
      operation: 'receiveOrder',
      schemaPath: '/type',
      classification: 'unclassified',
      classificationSource: 'override',
      action: 'fail',
      nativeEdits: expect.arrayContaining([
        {
          path: operationAlias,
          nativeAction: 'edit',
          nativeClassification: 'unclassified',
          overrideClassification: 'unclassified',
          before: 'string',
          after: 'integer',
        },
      ]),
    },
    {
      operation: 'sendOrder',
      schemaPath: '/type',
      classification: 'breaking',
      classificationSource: 'payload-analyzer',
      action: 'fail',
    },
  ];
  for (const comparison of [git, saved, renamed]) {
    expect(comparison.result).toEqual({ success: false });
    expect(comparison.report.findings).toMatchObject(expected);
  }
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
        active: [
          expect.objectContaining({
            classification: 'non-breaking',
            action: 'pass',
          }),
        ],
      }),
      expect.objectContaining({
        project: 'orders',
        operation: 'sendOrder',
        direction: 'send',
        schemaPath: '/enum',
        proposed: { classification: 'breaking', action: 'fail' },
        active: [
          expect.objectContaining({
            classification: 'breaking',
            action: 'fail',
          }),
        ],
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

it('blocks a sender that adds a distinct event to its explicit selection', async () => {
  const before = document({ type: 'string', enum: ['order'] });
  const orders = before.channels.orders;
  Object.assign(orders.messages, {
    refund: { payload: { type: 'string', enum: ['refund'] } },
  });
  const revision = (names: string[]) => ({
    ...before,
    operations: {
      sendOrder: {
        action: 'send',
        channel: { $ref: '#/channels/orders' },
        messages: names.map((name) => ({
          $ref: '#/channels/orders/messages/' + name,
        })),
      },
    },
  });
  write('archived.yaml', revision(['order']));
  write(bundleOutput, revision(['order', 'refund']));
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [
        {
          path: '/operations/sendOrder/messages/1',
          type: 'non-breaking',
          action: 'add',
        },
      ],
    }),
  });

  const { result, report } = await run({ baselineFile: 'archived.yaml' });

  expect(result.success).toBe(false);
  expect(report.findings).toMatchObject([
    {
      operation: 'sendOrder',
      direction: 'send',
      location: '/operations/sendOrder/messages',
      classification: 'breaking',
      semanticResult: 'incompatible',
      nativeEdits: [
        {
          path: '/operations/sendOrder/messages/1',
          nativeClassification: 'non-breaking',
        },
      ],
    },
  ]);
});

it('reports separate sender findings for headers and payload that reference one schema', async () => {
  const schemaRef = { $ref: '#/components/schemas/Order' };
  function revision(values: string[]) {
    const value = document(schemaRef);
    const orders = value.channels.orders;
    Object.assign(orders.messages.order, { headers: schemaRef });
    Object.assign(orders.messages, {
      refund: { payload: { type: 'boolean' } },
    });
    const channel = { $ref: '#/channels/orders' };
    return {
      ...value,
      operations: {
        sendOrder: {
          action: 'send',
          channel,
          messages: [{ $ref: '#/channels/orders/messages/order' }],
        },
        sendRefund: {
          action: 'send',
          channel,
          messages: [{ $ref: '#/channels/orders/messages/refund' }],
        },
      },
      components: {
        schemas: {
          Order: {
            type: 'object',
            properties: { event: { type: 'string', enum: values } },
          },
        },
      },
    };
  }
  write('archived.yaml', revision(['order']));
  write(bundleOutput, revision(['order', 'return']));
  const field = '/properties/event/enum';
  const component = '/components/schemas/Order' + field + '/1';
  const payload = '/channels/orders/messages/order/payload' + field + '/1';
  const headers = '/channels/orders/messages/order/headers' + field + '/1';
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [component, payload, headers].map((path) => ({
        path,
        type: 'unclassified',
        action: 'add',
        after: 'return',
        isArrayIndex: true,
      })),
    }),
  });

  const { result, report } = await run({ baselineFile: 'archived.yaml' });

  expect(result.success).toBe(false);
  expect(report.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: 'sendOrder',
        direction: 'send',
        messageName: 'order',
        location: payload,
        classification: 'breaking',
        semanticResult: 'incompatible',
        nativeEdits: [
          expect.objectContaining({ path: component }),
          expect.objectContaining({ path: payload }),
        ],
      }),
      expect.objectContaining({
        operation: 'sendOrder',
        direction: 'send',
        messageName: 'order',
        location: '/channels/orders/messages/order/headers' + field,
        classification: 'breaking',
        semanticResult: 'incompatible',
        nativeEdits: [
          expect.objectContaining({ path: component }),
          expect.objectContaining({ path: headers }),
        ],
      }),
    ]),
  );
  expect(report.findings).toHaveLength(2);
});

it('blocks reversing an operation action and names its route', async () => {
  const before = document({ type: 'string' });
  const after = document({ type: 'string' });
  before.operations.receiveOrder.action = 'send';
  write('archived.yaml', before);
  write(bundleOutput, after);
  diff.mockReturnValue({ getOutput: () => ({ changes: [] }) });

  const { result, report } = await run({ baselineFile: 'archived.yaml' });

  expect(result.success).toBe(false);
  expect(report.findings).toMatchObject([
    {
      operation: 'receiveOrder',
      direction: 'receive',
      location: '/operations/receiveOrder/action',
      classification: 'breaking',
      message: expect.stringContaining('orders'),
    },
  ]);
});

it('blocks a changed channel address during a verified rename and identifies its operation', async () => {
  const before = document({ type: 'string' });
  const after = document({ type: 'string' });
  after.channels.orders.address = 'orders.v2';
  const against = commitBaseline('former-orders', before);
  write('contracts/orders/asyncapi.json', after);
  context.projectName = 'asyncapi-governance';
  context.targetName = 'check-deletions';
  diff.mockReturnValue({ getOutput: () => ({ changes: [] }) });

  const { result, report } = await run(
    {
      against,
      renames: { 'former-orders': 'orders' },
    },
    checkDeletions,
  );

  expect(result.success).toBe(false);
  expect(report.findings).toMatchObject([
    {
      operation: 'receiveOrder',
      direction: 'receive',
      location: '/projects/orders/channels/orders/address',
      classification: 'breaking',
      message: expect.stringMatching(/orders.*orders\.v2/),
    },
  ]);
});

it('treats a selection through two channel aliases of one component message as equivalent', async () => {
  function revision(key: string) {
    const value = document({ type: 'string' });
    const event = { $ref: '#/components/messages/OrderEvent' };
    return {
      ...value,
      channels: {
        orders: {
          ...value.channels.orders,
          messages: { order: event, alias: event },
        },
      },
      operations: {
        receiveOrder: {
          ...value.operations.receiveOrder,
          messages: [{ $ref: '#/channels/orders/messages/' + key }],
        },
      },
      components: {
        messages: { OrderEvent: value.channels.orders.messages.order },
      },
    };
  }
  write('archived.yaml', revision('order'));
  write(bundleOutput, revision('alias'));
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [
        {
          path: '/operations/receiveOrder/messages/0',
          type: 'breaking',
          action: 'edit',
        },
      ],
    }),
  });

  const { result, report } = await run({
    baselineFile: 'archived.yaml',
    shadow: true,
  });

  expect(result.success).toBe(true);
  expect(report.findings).toMatchObject([
    {
      operation: 'receiveOrder',
      classification: 'non-breaking',
      semanticResult: 'compatible',
    },
  ]);
  expect(report.shadow).toMatchObject([
    {
      operation: 'receiveOrder',
      proposed: { classification: 'non-breaking', action: 'pass' },
    },
  ]);
});

it('leaves an indistinguishable replacement under review while retaining an unrelated address break', async () => {
  function revision(selected: string, route: string) {
    const value = document({ type: 'string' });
    return {
      ...value,
      channels: {
        orders: {
          ...value.channels.orders,
          messages: {
            ...value.channels.orders.messages,
            alias: {
              payload: { type: 'string' },
              description: 'Indistinguishable on the wire',
            },
          },
        },
        notices: {
          address: route,
          messages: { notice: { payload: { type: 'string' } } },
        },
      },
      operations: {
        receiveOrder: {
          ...value.operations.receiveOrder,
          messages: [{ $ref: '#/channels/orders/messages/' + selected }],
        },
        sendNotice: { action: 'send', channel: { $ref: '#/channels/notices' } },
      },
    };
  }
  write('archived.yaml', revision('order', 'notices'));
  write(bundleOutput, revision('alias', 'notices.v2'));
  diff.mockReturnValue({ getOutput: () => ({ changes: [] }) });

  const { result, report } = await run({ baselineFile: 'archived.yaml' });

  expect(result.success).toBe(false);
  expect(report.findings).toMatchObject([
    {
      operation: 'sendNotice',
      location: '/channels/notices/address',
      classification: 'breaking',
    },
    {
      operation: 'receiveOrder',
      location: '/operations/receiveOrder/messages',
      classification: 'unclassified',
      semanticResult: 'unknown',
    },
  ]);
});

it('blocks using a CLI override to downgrade a breaking Git comparison', async () => {
  const before = document({ type: 'string' });
  const after = document({ type: 'integer' });
  const against = commitBaseline('orders', before);
  write('contracts/orders/asyncapi.json', after);
  write(bundleOutput, after);
  write('rules.json', {
    [schemaType]: {
      add: 'non-breaking',
      remove: 'non-breaking',
      edit: 'non-breaking',
    },
  });
  diff.mockImplementation((_, __, { override }) => ({
    getOutput: () => ({
      changes: [
        {
          path: schemaType,
          type: override?.[schemaType]?.edit ?? 'breaking',
          action: 'edit',
          before: 'string',
          after: 'integer',
        },
      ],
    }),
  }));

  const { result, report } = await run({ against, overrideFile: 'rules.json' });

  expect(result.success).toBe(false);
  expect(report.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        ruleId: 'override-rule-changed',
        location:
          '/projects/orders/overrideFile/~1channels~1orders~1messages~1order~1payload~1type/edit',
        before: null,
        after: 'non-breaking',
        action: 'fail',
      }),
      expect.objectContaining({
        path: schemaType,
        classification: 'non-breaking',
        classificationSource: 'override',
        action: 'pass',
      }),
    ]),
  );
});

it('passes a sender selection narrowing when native evidence agrees', async () => {
  const value = document({ type: 'string', enum: ['order'] });
  Object.assign(value.channels.orders.messages, {
    refund: { payload: { type: 'string', enum: ['refund'] } },
  });
  const revision = (names: string[]) => ({
    ...value,
    operations: {
      send: {
        action: 'send',
        channel: { $ref: '#/channels/orders' },
        messages: names.map((name) => ({
          $ref: '#/channels/orders/messages/' + name,
        })),
      },
    },
  });
  write('archived.yaml', revision(['order', 'refund']));
  write(bundleOutput, revision(['order']));
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [
        {
          path: '/operations/send/messages/1',
          type: 'non-breaking',
          action: 'remove',
        },
      ],
    }),
  });

  const { result, report } = await run({ baselineFile: 'archived.yaml' });

  expect(result.success).toBe(true);
  expect(report.findings).toMatchObject([
    {
      operation: 'send',
      classification: 'non-breaking',
      semanticResult: 'compatible',
      action: 'pass',
    },
  ]);
});

it('assigns one active decision to each selection observation sharing a parent override', async () => {
  function tagged(tag: string) {
    return {
      type: 'object',
      required: ['event'],
      properties: { event: { type: 'string', const: tag } },
    };
  }

  const baseline = document(tagged('A'));
  baseline.operations.receiveOrder.action = 'send';
  const components = {
    messages: {
      alias: { payload: tagged('A') },
      distinct: { payload: tagged('C') },
    },
  };
  const revision = {
    ...baseline,
    components,
    channels: {
      orders: {
        ...baseline.channels.orders,
        messages: {
          ...baseline.channels.orders.messages,
          alias: { $ref: '#/components/messages/alias' },
          distinct: { $ref: '#/components/messages/distinct' },
        },
      },
    },
  };
  const parent = '/components/messages';
  const rule = {
    add: 'non-breaking',
    remove: 'non-breaking',
    edit: 'non-breaking',
  };
  write('overrides.json', { [parent]: rule });
  write('archived.yaml', baseline);
  write(bundleOutput, revision);
  diff.mockImplementation((_, __, { override }) => ({
    getOutput: () => ({
      changes: [
        {
          path: parent,
          type: override?.[parent]?.add ?? 'unclassified',
          action: 'add',
          after: components.messages,
        },
      ],
    }),
  }));

  const { result, report } = await run({
    baselineFile: 'archived.yaml',
    overrideFile: 'overrides.json',
    shadow: true,
  });

  expect(result.success).toBe(true);
  expect(report.shadow).toMatchObject(
    ['breaking', 'unclassified'].map((classification) => ({
      operation: 'receiveOrder',
      direction: 'send',
      ruleId: 'operation-message-selection',
      proposed: { classification, action: 'fail' },
      native: [{ path: parent, applicable: true }],
      active: [
        {
          classification: 'non-breaking',
          classificationSource: 'override',
          action: 'pass',
          path: parent,
        },
      ],
    })),
  );
});
