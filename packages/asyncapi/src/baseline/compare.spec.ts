import { expect, it } from 'vitest';
import { compareBundles } from './compare';

function source(direction: 'send' | 'receive') {
  return {
    asyncapi: '3.0.0',
    info: {
      title: 'Shop notices',
      version: '1.0.0',
      description: 'Original text',
    },
    channels: {
      orders: {
        address: 'orders',
        messages: {
          created: {
            name: 'OrderCreated',
            payload: {
              type: 'object',
              properties: {
                orderId: { type: 'string' },
                priority: { type: 'string', enum: ['normal', 'high'] },
              },
              required: ['orderId'],
            },
          },
        },
      },
    },
    operations: {
      handle: {
        action: direction,
        channel: { $ref: '#/channels/orders' },
        messages: [{ $ref: '#/channels/orders/messages/created' }],
      },
    },
  };
}
type Source = ReturnType<typeof source>;
const payload = (value: Source) =>
  value.channels.orders.messages.created.payload;
function compare(old: unknown, current: unknown) {
  return compareBundles(JSON.stringify(old), JSON.stringify(current));
}

it.each([
  [
    'channel removed',
    (value: Source) => ({ ...value, channels: {}, operations: {} }),
    'channel-removed',
  ],
  [
    'channel address changed',
    (value: Source) => {
      value.channels.orders.address = 'new-address';
      return value;
    },
    'channel-removed',
  ],
  [
    'message removed',
    (value: Source) => ({
      ...value,
      channels: { orders: { address: 'orders' } },
      operations: {},
    }),
    'message-removed',
  ],
  [
    'operation removed',
    (value: Source) => ({ ...value, operations: {} }),
    'operation-removed',
  ],
  [
    'direction flipped',
    (value: Source) => {
      value.operations.handle.action = 'receive';
      return value;
    },
    'operation-direction-changed',
  ],
  [
    'send required field removed',
    (value: Source) => {
      Reflect.deleteProperty(payload(value).properties, 'orderId');
      payload(value).required = [];
      return value;
    },
    'payload-required-incompatible',
  ],
  [
    'send field made optional',
    (value: Source) => {
      payload(value).required = [];
      return value;
    },
    'payload-required-incompatible',
  ],
  [
    'string field changed to integer',
    (value: Source) => {
      payload(value).properties.orderId.type = 'integer';
      return value;
    },
    'payload-type-changed',
  ],
  [
    'send enum widened',
    (value: Source) => {
      payload(value).properties.priority.enum.push('low');
      return value;
    },
    'payload-enum-incompatible',
  ],
] as const)('classifies %s as breaking', (_name, change, ruleId) => {
  const before = source('send');
  expect(compare(before, change(structuredClone(before)))).toContainEqual(
    expect.objectContaining({
      ruleId,
      severity: 'breaking',
      location: expect.stringMatching(/^\//),
    }),
  );
});

it.each(['optionality', 'enum', 'new required field'])(
  'checks receiver %s against old senders',
  (change) => {
    const before = source('receive');
    const after = structuredClone(before);
    if (change === 'optionality') payload(after).required.push('priority');
    else if (change === 'new required field') {
      Object.assign(payload(after).properties, {
        customer: { type: 'string' },
      });
      payload(after).required.push('customer');
    } else payload(after).properties.priority.enum = ['high'];
    expect(compare(before, after)).toContainEqual(
      expect.objectContaining({
        severity: 'breaking',
        ruleId:
          change === 'enum'
            ? 'payload-enum-incompatible'
            : 'payload-required-incompatible',
      }),
    );
  },
);

it('accepts description edits, a new independent channel and optional fields in open objects', () => {
  const before = source('send');
  const after = structuredClone(before);
  after.info.description = 'New text';
  Object.assign(after.channels, { unrelated: { address: 'unrelated' } });
  Object.assign(payload(after).properties, { comment: { type: 'string' } });
  expect(compare(before, after)).toEqual([]);
});

it('accepts revised documentation on a server referenced by a channel', () => {
  const before = source('send');
  const baseline = {
    ...before,
    servers: {
      east: { host: 'east.example.com:9092', protocol: 'kafka' },
    },
  };
  Object.assign(baseline.channels.orders, {
    servers: [{ $ref: '#/servers/east' }],
  });
  const current = structuredClone(baseline);
  Object.assign(current.servers.east, { description: 'East coast broker' });
  expect(compare(baseline, current)).toEqual([]);
});

it('accepts parameter and server variable documentation while checking their values', () => {
  const before = source('send');
  const baseline = {
    ...before,
    servers: {
      east: {
        host: '{description}.example.com:9092',
        protocol: 'kafka',
        variables: {
          description: { default: 'east', description: 'Original' },
        },
      },
    },
    channels: {
      orders: {
        ...before.channels.orders,
        address: 'orders/{description}',
        parameters: {
          description: { default: 'orders', description: 'Original' },
        },
        servers: [{ $ref: '#/servers/east' }],
      },
    },
  };
  const current = structuredClone(baseline);
  current.servers.east.variables.description.description =
    'Revised variable documentation';
  current.channels.orders.parameters.description.description =
    'Revised parameter documentation';
  expect(compare(baseline, current)).toEqual([]);

  current.servers.east.variables.description.default = 'west';
  current.channels.orders.parameters.description.default = 'returns';
  expect(compare(baseline, current)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        location: '/servers',
        severity: 'review-required',
      }),
      expect.objectContaining({
        location: '/channels/orders~1{description}/parameters',
        severity: 'review-required',
      }),
    ]),
  );
});

it('accepts nested schema documentation changes on an unselected message', () => {
  const baseline = source('send');
  const cancelled = {
    name: 'OrderCancelled',
    payload: {
      type: 'object',
      properties: { description: { type: 'string', description: 'Old docs' } },
    },
  };
  Object.assign(baseline.channels.orders.messages, { cancelled });
  const current = structuredClone(baseline);
  const edited = structuredClone(cancelled);
  edited.payload.properties.description.description = 'New docs';
  Object.assign(current.channels.orders.messages, { cancelled: edited });
  expect(compare(baseline, current)).toEqual([]);

  edited.payload.properties.description.type = 'integer';
  expect(compare(baseline, current)).toContainEqual(
    expect.objectContaining({ severity: 'review-required' }),
  );
});

it('accepts documentation edits when two channels already share an address', () => {
  const before = source('send');
  const baseline = {
    ...before,
    channels: {
      orders: { ...before.channels.orders, description: 'Original' },
      standby: { ...before.channels.orders, description: 'Standby' },
    },
  };
  const current = structuredClone(baseline);
  current.channels.orders.description = 'New channel documentation';
  Object.assign(payload(current), { description: 'New payload documentation' });
  expect(compare(baseline, current)).toEqual([]);

  Object.assign(current.channels.orders, {
    bindings: { kafka: { partitions: 2 } },
  });
  expect(compare(baseline, current)).toContainEqual(
    expect.objectContaining({ ruleId: 'channel-identity-ambiguous' }),
  );
});

it.each(['orders', 'alias'])(
  'requires review of another operation publishing on an existing address via %s',
  (channel) => {
    const before = source('send');
    const cancelled = { name: 'OrderCancelled', payload: { type: 'integer' } };
    Object.assign(before.channels.orders.messages, { cancelled });
    const after = structuredClone(before);
    if (channel === 'alias') {
      Object.assign(after.channels, {
        alias: { address: 'orders', messages: { cancelled } },
      });
    }
    Object.assign(after.operations, {
      publishCancellation: {
        action: 'send',
        channel: { $ref: '#/channels/' + channel },
        messages: [{ $ref: '#/channels/' + channel + '/messages/cancelled' }],
      },
    });
    expect(compare(before, after)).toContainEqual(
      expect.objectContaining({
        severity: 'review-required',
        location: '/operations/publishCancellation',
      }),
    );
    Object.assign(after.channels, {
      independent: { address: 'independent', messages: { cancelled } },
    });
    Reflect.deleteProperty(after.channels, 'alias');
    Object.assign(after.operations, {
      publishCancellation: {
        action: 'send',
        channel: { $ref: '#/channels/independent' },
        messages: [{ $ref: '#/channels/independent/messages/cancelled' }],
      },
    });
    expect(compare(before, after)).toEqual([]);
  },
);

it.each([undefined, null])(
  'requires review of a new operation on an existing channel with address %s',
  (address) => {
    const baseline = source('send');
    const canceled = { name: 'OrderCanceled', payload: { type: 'string' } };
    Object.assign(baseline.channels.orders, { address });
    Object.assign(baseline.channels.orders.messages, { canceled });
    expect(compare(baseline, structuredClone(baseline))).toEqual([]);

    const current = structuredClone(baseline);
    Object.assign(current.operations, {
      publishCancellation: {
        action: 'send',
        channel: { $ref: '#/channels/orders' },
        messages: [{ $ref: '#/channels/orders/messages/canceled' }],
      },
    });
    expect(compare(baseline, current)).toContainEqual(
      expect.objectContaining({
        severity: 'review-required',
        location: '/operations/publishCancellation',
      }),
    );
  },
);

it.each([undefined, null])(
  'accepts a new optional field when the send still points to the same addressless channel (%s)',
  (address) => {
    const baseline = source('send');
    Object.assign(baseline.channels.orders, { address });
    const current = structuredClone(baseline);
    Object.assign(payload(current).properties, { comment: { type: 'string' } });

    expect(compare(baseline, current)).toEqual([]);
  },
);

it('accepts an optional field on an addressless channel when the operation is a local reference', () => {
  const before = source('send');
  Object.assign(before.channels.orders, { address: null });
  const baseline = {
    ...before,
    components: { operations: { publisher: before.operations.handle } },
    operations: { handle: { $ref: '#/components/operations/publisher' } },
  };
  const current = structuredClone(baseline);
  Object.assign(current.channels.orders.messages.created.payload.properties, {
    comment: { type: 'string' },
  });

  expect(compare(baseline, current)).toEqual([]);
});

it('requires review when an existing send switches between different addressless channels with identical messages', () => {
  const before = source('send');
  const baseline = {
    ...before,
    channels: {
      orders: { ...before.channels.orders, address: null },
      standby: { ...before.channels.orders, address: null },
    },
  };
  const current = structuredClone(baseline);
  current.operations.handle.channel.$ref = '#/channels/standby';
  current.operations.handle.messages[0].$ref =
    '#/channels/standby/messages/created';

  expect(compare(baseline, current)).toContainEqual(
    expect.objectContaining({
      severity: 'review-required',
      location: '/operations/handle/channel',
    }),
  );
});

it.each(['orders', undefined, null])(
  'requires review when an operation switches servers with channel address %s',
  (address) => {
    const before = source('send');
    const baseline = {
      ...before,
      servers: {
        primary: { host: 'primary.example.com:9092', protocol: 'kafka' },
        secondary: { host: 'secondary.example.com:9092', protocol: 'kafka' },
      },
      channels: {
        orders: {
          ...before.channels.orders,
          address,
          servers: [{ $ref: '#/servers/primary' }],
        },
        standby: {
          ...before.channels.orders,
          address,
          servers: [{ $ref: '#/servers/secondary' }],
        },
      },
    };
    const current = structuredClone(baseline);
    current.operations.handle.channel.$ref = '#/channels/standby';
    current.operations.handle.messages[0].$ref =
      '#/channels/standby/messages/created';

    expect(compare(baseline, current)).toContainEqual(
      expect.objectContaining({
        severity: 'review-required',
        location: '/operations/handle/channel/servers',
      }),
    );
  },
);

it('requires review when an operation switches to a channel with different bindings', () => {
  const before = source('send');
  const baseline = {
    ...before,
    channels: {
      orders: {
        ...before.channels.orders,
        bindings: { kafka: { partitions: 1 } },
      },
      standby: {
        ...before.channels.orders,
        bindings: { kafka: { partitions: 2 } },
      },
    },
  };
  const current = structuredClone(baseline);
  current.operations.handle.channel.$ref = '#/channels/standby';
  current.operations.handle.messages[0].$ref =
    '#/channels/standby/messages/created';

  expect(compare(baseline, current)).toContainEqual(
    expect.objectContaining({
      severity: 'review-required',
      location: '/operations/handle/channel/bindings',
    }),
  );
});

it('accepts a switch to an equivalent channel with a different description', () => {
  const before = source('send');
  const baseline = {
    ...before,
    channels: {
      orders: { ...before.channels.orders, description: 'Original' },
      alias: { ...before.channels.orders, description: 'Alias' },
    },
  };
  const current = structuredClone(baseline);
  current.operations.handle.channel.$ref = '#/channels/alias';
  current.operations.handle.messages[0].$ref =
    '#/channels/alias/messages/created';

  expect(compare(baseline, current)).toEqual([]);
});

it('accepts aliases reorganized into local references', () => {
  const before = source('send');
  const after = structuredClone(before);
  const order = after.channels.orders;
  const body = order.messages.created.payload;
  const renamed = {
    ...after,
    components: { schemas: { RenamedPayload: body } },
    channels: {
      renamed: {
        ...order,
        messages: {
          renamed: {
            name: 'OrderCreated',
            payload: { $ref: '#/components/schemas/RenamedPayload' },
          },
        },
      },
    },
    operations: {
      handle: {
        ...after.operations.handle,
        channel: { $ref: '#/channels/renamed' },
        messages: [{ $ref: '#/channels/renamed/messages/renamed' }],
      },
    },
  };
  expect(compare(before, renamed)).toEqual([]);
});

it.each(['oneOf', 'if', 'format', 'additionalProperties'])(
  'requires review of changed schema keyword %s',
  (keyword) => {
    const before = source('send');
    const after = structuredClone(before);
    Object.assign(payload(after), {
      [keyword]:
        keyword === 'oneOf'
          ? [{ type: 'object' }]
          : keyword === 'if'
            ? { required: ['orderId'] }
            : keyword === 'format'
              ? 'unknown-format'
              : false,
    });
    expect(compare(before, after)).toContainEqual(
      expect.objectContaining({
        severity: 'review-required',
        location: expect.stringMatching(new RegExp('/' + keyword + '$')),
      }),
    );
  },
);

it.each([
  [
    'enum',
    [{ description: 'application value' }],
    [{ description: 'new value' }],
    'payload-enum-incompatible',
  ],
  [
    'default',
    { description: 'application value' },
    { description: 'new value' },
    'unsupported-change',
  ],
  [
    'x-application',
    { description: 'application value' },
    { description: 'new value' },
    'unsupported-change',
  ],
])(
  'retains changes to data containing a description in %s',
  (field, initial, revised, ruleId) => {
    const baseline = source('send');
    Object.assign(payload(baseline), { [String(field)]: initial });
    const current = structuredClone(baseline);
    Object.assign(payload(current), { [String(field)]: revised });
    expect(compare(baseline, current)).toContainEqual(
      expect.objectContaining({ ruleId }),
    );
  },
);

it('retains bindings review when a type also breaks', () => {
  const before = source('send');
  const after = structuredClone(before);
  payload(after).properties.orderId.type = 'integer';
  Object.assign(after.operations.handle, {
    bindings: { kafka: { groupId: { type: 'string' } } },
  });
  expect(compare(before, after)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        severity: 'review-required',
        location: '/operations/handle/bindings',
      }),
      expect.objectContaining({
        severity: 'breaking',
        ruleId: 'payload-type-changed',
      }),
    ]),
  );
});

it('requires review of an unmatched operation rename instead of pairing it automatically', () => {
  const before = source('send');
  const after = {
    ...before,
    operations: { renamed: before.operations.handle },
  };
  expect(compare(before, after)).toContainEqual(
    expect.objectContaining({
      severity: 'review-required',
      ruleId: 'operation-rename',
      location: '/operations/handle',
    }),
  );
});

it('reports a changed payload with no operation to establish compatibility direction', () => {
  const before = { ...source('send'), operations: {} };
  const after = structuredClone(before);
  payload(after as Source).properties.orderId.type = 'integer';
  expect(compare(before as Source, after)).toContainEqual(
    expect.objectContaining({
      severity: 'review-required',
      ruleId: 'operation-direction-unknown',
    }),
  );
});

it('requires review when an existing send starts selecting another message', () => {
  const baseline = source('send');
  Object.assign(baseline.channels.orders.messages, {
    canceled: { name: 'OrderCanceled', payload: { type: 'string' } },
  });
  const current = structuredClone(baseline);
  current.operations.handle.messages.push({
    $ref: '#/channels/orders/messages/canceled',
  });
  expect(compare(baseline, current)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ severity: 'review-required' }),
    ]),
  );
});
