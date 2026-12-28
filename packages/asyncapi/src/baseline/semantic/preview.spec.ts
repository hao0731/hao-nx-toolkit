import { beforeEach, expect, it, vi } from 'vitest';
import { resolveComparisonEngine } from '../compare';
import { resolveAsyncApiTool } from '../../tools/resolve';

vi.mock('../../tools/resolve');

const diff = vi.fn();
beforeEach(() => {
  diff.mockReset();
  vi.mocked(resolveAsyncApiTool).mockReturnValue({
    version: '0.6.1',
    bin: () => {
      throw new Error('Unexpected binary request');
    },
    load: () => ({ diff }),
  });
});

function bundle(type: string) {
  const document = {
    channels: {
      orders: {
        address: 'orders',
        messages: { order: { payload: { type } } },
      },
    },
    operations: {
      receiveOrder: {
        action: 'receive',
        channel: { $ref: '#/channels/orders' },
      },
    },
  };
  return { text: JSON.stringify(document), document, references: document };
}

it.each(['missing', 'non-breaking'] as const)(
  'previews an input type break with %s native evidence and preserves the active result',
  (native) => {
    const path = '/channels/orders/messages/order/payload/type';
    diff.mockReturnValue({
      getOutput: () => ({
        changes:
          native === 'missing'
            ? []
            : [
                {
                  type: native,
                  action: 'edit',
                  path,
                  before: 'string',
                  after: 'integer',
                },
              ],
      }),
    });
    const engine = resolveComparisonEngine(process.cwd());
    const before = bundle('string');
    const after = bundle('integer');
    const policy = { mode: 'enforce', unclassified: 'error' } as const;
    const active = engine.compare(before, after, policy, undefined, null);

    const comparison = engine.compareWithPreview(
      before,
      after,
      policy,
      undefined,
      null,
    );

    expect(comparison.findings).toEqual(active);
    expect(active.every(({ action }) => action === 'pass')).toBe(true);
    expect(comparison.preview).toMatchObject([
      {
        operation: 'receiveOrder',
        messageName: 'order',
        direction: 'receive',
        schemaPath: '/type',
        ruleId: 'payload-type-changed',
        active:
          native === 'missing'
            ? []
            : [{ classification: 'non-breaking', action: 'pass' }],
        proposed: { classification: 'breaking', action: 'fail' },
        native:
          native === 'missing'
            ? []
            : [{ path, nativeClassification: 'non-breaking' }],
        reason: expect.stringMatching(/string.*integer/),
      },
    ]);
  },
);

it('preserves native review for an ambiguous operation when another use proves compatibility', () => {
  function revision(values: string[]) {
    const { document } = bundle('string');
    return {
      ...document,
      channels: {
        orders: {
          address: 'orders',
          messages: { order: { payload: { type: 'string', enum: values } } },
        },
      },
      operations: {
        ...document.operations,
        uncertain: { ...document.operations.receiveOrder, action: 'send' },
      },
    };
  }
  const before = revision(['old']);
  const after = revision(['old', 'new']);
  // The selected schema stays matched, but a changed direction has no
  // single containment direction that can establish compatibility.
  after.operations.uncertain.action = 'receive';
  const path = '/channels/orders/messages/order/payload/enum/1';
  diff.mockReturnValue({
    getOutput: () => ({
      changes: [{ path, action: 'add', type: 'unclassified' }],
    }),
  });
  const engine = resolveComparisonEngine(process.cwd());
  const findings = engine.compare(
    { document: before, references: before, text: JSON.stringify(before) },
    { document: after, references: after, text: JSON.stringify(after) },
    { mode: 'enforce', unclassified: 'error' },
  );

  expect(findings).toMatchObject([
    {
      path,
      classification: 'unclassified',
      classificationSource: 'native',
      action: 'fail',
    },
    {
      operation: 'receiveOrder',
      schemaPath: '/enum',
      classification: 'non-breaking',
      action: 'pass',
    },
  ]);
});

function nestedBundle(
  position: 'additionalProperties' | 'oneOf',
  value: Record<string, string>,
) {
  const base = bundle('object').document;
  const revision = (nested: object) => ({
    ...base,
    components: { schemas: { Value: value } },
    channels: {
      orders: {
        address: 'orders',
        messages: {
          order: {
            payload: {
              type: 'object',
              [position]: position === 'oneOf' ? [nested] : nested,
            },
          },
        },
      },
    },
  });
  const references = revision({ $ref: '#/components/schemas/Value' });
  return {
    text: JSON.stringify(references),
    references,
    document: revision(value),
  };
}

// Supplementary coverage for the composition positions tracked by the same alias indexing.
it.each([
  ['additionalProperties', 'additionalProperties/type'],
  ['oneOf', 'oneOf/0/type'],
] as const)('honors a component override under %s', (position, relative) => {
  const component = '/components/schemas/Value/type';
  const inline = '/channels/orders/messages/order/payload/' + relative;
  diff.mockImplementation((_, __, { override }) => ({
    getOutput: () => ({
      changes: [component, inline].map((path) => ({
        path,
        type: override?.[path]?.edit ?? 'unclassified',
        action: 'edit',
        before: 'string',
        after: 'integer',
      })),
    }),
  }));
  const engine = resolveComparisonEngine(process.cwd());
  const findings = engine.compare(
    nestedBundle(position, { type: 'string' }),
    nestedBundle(position, { type: 'integer' }),
    { mode: 'enforce', unclassified: 'error' },
    {
      [component]: {
        add: 'non-breaking',
        remove: 'non-breaking',
        edit: 'non-breaking',
      },
    },
  );

  expect(findings).toMatchObject([
    {
      classification: 'non-breaking',
      classificationSource: 'override',
      action: 'pass',
      operation: 'receiveOrder',
      nativeEdits: [
        { path: component, overrideClassification: 'non-breaking' },
        { path: inline },
      ],
    },
  ]);
});

it('keeps an uncovered dictionary constraint in review beside a narrower override', () => {
  const path = '/components/schemas/Value/type';
  diff.mockImplementation((_, __, { override }) => ({
    getOutput: () => ({
      changes: [
        {
          path,
          type: override?.[path]?.edit ?? 'unclassified',
          action: 'edit',
          before: 'string',
          after: 'integer',
        },
      ],
    }),
  }));

  const { findings } = resolveComparisonEngine(
    process.cwd(),
  ).compareWithPreview(
    nestedBundle('additionalProperties', {
      type: 'string',
      pattern: '^order-',
    }),
    nestedBundle('additionalProperties', {
      type: 'integer',
      pattern: '^invoice-',
    }),
    { mode: 'enforce', unclassified: 'error' },
    {
      [path]: {
        add: 'non-breaking',
        remove: 'non-breaking',
        edit: 'non-breaking',
      },
    },
  );

  expect(findings).toMatchObject([
    {
      path,
      classification: 'non-breaking',
      classificationSource: 'override',
      action: 'pass',
      operation: 'receiveOrder',
      schemaPath: '/additionalProperties/type',
    },
    {
      classification: 'unclassified',
      classificationSource: 'payload-analyzer',
      action: 'fail',
      operation: 'receiveOrder',
      schemaPath: '/additionalProperties',
    },
  ]);
});
