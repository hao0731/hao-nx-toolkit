import { preserveComponentReferences } from './preserve-component-references';
import { parseYamlConfig } from './yaml';

const entry = 'asyncapi.yaml';

it('retains a payload pointer into another channel in the bundle', () => {
  const source = `asyncapi: 3.0.0
info:
  title: Pointer test
  version: 1.0.0
channels:
  source:
    address: source
    messages:
      done:
        payload:
          type: object
          properties:
            id:
              type: integer
  output:
    address: output
    messages:
      copy:
        payload:
          $ref: '#/channels/source/messages/done/payload'
operations:
  emit:
    action: send
    channel:
      $ref: '#/channels/output'
    messages:
      - $ref: '#/channels/output/messages/copy'
`;
  // @asyncapi/bundler 1.1.1 expands the payload and keeps operation references.
  const bundled = source.replace(
    "          $ref: '#/channels/source/messages/done/payload'",
    '          type: object\n          properties:\n            id:\n              type: integer',
  );

  expect(
    parseYamlConfig(preserveComponentReferences(source, bundled, entry), entry),
  ).toEqual(parseYamlConfig(source, entry));
});

it('keeps a payload inline when restoring a channel alias would remove its target', () => {
  const channelRef = { $ref: '#/components/channels/Source' };
  const payload = { type: 'integer' };
  const channel = { address: 'source', messages: { done: { payload } } };
  const output = (value: object) => ({
    address: 'output',
    messages: { copy: { payload: value } },
  });
  const original = {
    channels: {
      source: channelRef,
      output: output({ $ref: '#/channels/source/messages/done/payload' }),
    },
    components: { channels: { Source: channel } },
  };
  const bundled = {
    ...original,
    channels: { source: channel, output: output(payload) },
  };

  expect(
    parseYamlConfig(
      preserveComponentReferences(
        JSON.stringify(original),
        JSON.stringify(bundled),
        entry,
      ),
      entry,
    ),
  ).toEqual({
    ...bundled,
    channels: { source: channelRef, output: output(payload) },
  });
});

it('retains an array item pointer whose target remains a local reference in the bundle', () => {
  const schema = { type: 'string' };
  const itemRef = { $ref: '#/operations/emit/x-schema/messages/0' };
  const channels = (items: object) => ({
    output: {
      address: 'output',
      messages: { copy: { payload: { type: 'array', items } } },
    },
  });
  const original = {
    asyncapi: '3.0.0',
    info: { title: 'Pointer test', version: '1.0.0' },
    channels: channels(itemRef),
    operations: {
      emit: {
        action: 'send',
        channel: { $ref: '#/channels/output' },
        messages: [{ $ref: '#/channels/output/messages/copy' }],
        'x-schema': { messages: [{ $ref: '#/components/schemas/Identifier' }] },
      },
    },
    components: { schemas: { Identifier: schema } },
  };
  // The bundler expands the item but keeps the reference at its target.
  const bundled = { ...original, channels: channels(schema) };

  expect(
    parseYamlConfig(
      preserveComponentReferences(
        JSON.stringify(original),
        JSON.stringify(bundled),
        entry,
      ),
      entry,
    ),
  ).toEqual(original);
});

it('retains escaped property pointers into component channel payloads', () => {
  const target = { type: 'string' };
  const original = {
    components: {
      channels: {
        Source: {
          address: 'source',
          messages: {
            done: {
              payload: {
                type: 'object',
                properties: { 'a/b~c d': target },
              },
            },
          },
        },
      },
    },
    channels: {
      output: {
        address: 'output',
        messages: {
          copy: {
            payload: {
              $ref: '#/components/channels/Source/messages/done/payload/properties/a~1b~0c%20d',
            },
          },
          inline: { payload: target },
        },
      },
    },
  };
  const bundled = {
    ...original,
    channels: {
      output: {
        ...original.channels.output,
        messages: { copy: { payload: target }, inline: { payload: target } },
      },
    },
  };

  expect(
    parseYamlConfig(
      preserveComponentReferences(
        JSON.stringify(original),
        JSON.stringify(bundled),
        entry,
      ),
      entry,
    ),
  ).toEqual(original);
});

it.each([
  ['external', { $ref: './schemas.yaml#/Id' }, { type: 'string' }],
  [
    'with siblings',
    { $ref: '#/components/schemas/Id', description: 'Context' },
    { type: 'string' },
  ],
  [
    'with a different expansion',
    { $ref: '#/components/schemas/Id' },
    {
      type: 'integer',
    },
  ],
  [
    'with a malformed fragment',
    { $ref: '#/components/schemas/%ZZ' },
    {
      type: 'string',
    },
  ],
  [
    'with a circular target',
    { $ref: '#/components/schemas/Loop' },
    {
      type: 'string',
    },
  ],
] as const)(
  'keeps the bundle unchanged for a reference %s',
  (_, reference, expanded) => {
    const fixture = (payload: object) =>
      JSON.stringify({
        components: {
          schemas: {
            Id: { type: 'string' },
            Loop: { $ref: '#/components/schemas/Loop' },
          },
          messages: { Event: { payload } },
        },
      });
    const bundled = fixture(expanded);

    expect(
      preserveComponentReferences(fixture(reference), bundled, entry),
    ).toBe(bundled);
  },
);
