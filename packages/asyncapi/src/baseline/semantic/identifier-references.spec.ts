import { expect, it } from 'vitest';
import { builtinPayloadAnalyzer } from '../payload-analyzer';
import { observePayloadChanges } from './preview';

function bundle(id: string, type: string) {
  const document = (detail: Record<string, unknown>) => ({
    channels: {
      orders: {
        address: 'orders',
        messages: {
          order: { $ref: '#/components/messages/Order' },
        },
      },
    },
    operations: {
      receiveOrder: {
        action: 'receive',
        channel: { $ref: '#/channels/orders' },
      },
    },
    components: {
      messages: {
        Order: {
          payload: { $ref: '#/components/schemas/Order' },
        },
      },
      schemas: {
        Order: {
          $id: id,
          type: 'object',
          properties: { code: { type }, detail },
        },
        Detail: { type: 'string' },
      },
    },
  });
  return {
    document: document({ type: 'string', 'x-parser-schema-id': 'Detail' }),
    references: document({ $ref: '#/components/schemas/Detail' }),
  };
}

it('requires review when an identifier edit could redirect a reference that the parser expanded', () => {
  const { observations } = observePayloadChanges(
    bundle('https://example.org/v1/order', 'string'),
    bundle('https://example.org/v2/order', 'string'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations).toMatchObject([
    { operation: 'receiveOrder', verdict: { path: '', result: 'unknown' } },
  ]);
});

it('keeps a type break beside a reference under an unchanged identifier', () => {
  const { observations } = observePayloadChanges(
    bundle('https://example.org/order', 'string'),
    bundle('https://example.org/order', 'integer'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations).toMatchObject([
    {
      operation: 'receiveOrder',
      verdict: { path: '/properties/code/type', result: 'incompatible' },
    },
  ]);
});

it('compares an unreferenced identifier edit independently of an unused schema with references', () => {
  function revision(id: string) {
    const { document, references } = bundle(id, 'string');
    references.components.schemas.Order.properties.detail = { type: 'string' };
    return {
      document,
      references: {
        ...references,
        components: {
          ...references.components,
          schemas: {
            ...references.components.schemas,
            Unused: {
              properties: { detail: { $ref: '#/components/schemas/Detail' } },
            },
          },
        },
      },
    };
  }

  const { observations } = observePayloadChanges(
    revision('https://example.org/v1/order'),
    revision('https://example.org/v2/order'),
    builtinPayloadAnalyzer,
    [],
  );

  expect(observations).toMatchObject([
    {
      operation: 'receiveOrder',
      verdict: { path: '/$id', result: 'compatible' },
    },
  ]);
});
