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
    const active = engine.compare(before, after, policy);

    const comparison = engine.compareWithPreview(before, after, policy);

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
