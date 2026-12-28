import { expect, it } from 'vitest';
import { referencePaths } from './payload-references';

it('retains escaped names and the remaining schema path through each named reference', () => {
  const document = {
    payload: {
      $ref: '#/components/schemas/My%20name~1~0/properties/id~1type~0',
    },
    components: {
      schemas: {
        'My name/~': {
          properties: {
            'id/type~': { $ref: '#/components/schemas/Id' },
          },
        },
        Id: { type: 'string' },
      },
    },
  };
  expect(referencePaths(document, ['payload'], '/type')).toEqual([
    '/payload/type',
    '/components/schemas/My name~1~0/properties/id~1type~0/type',
    '/components/schemas/Id/type',
  ]);
});

it.each(['#/components/schemas/A', '#/components/schemas/A/properties/nested'])(
  'grants no reference scope through the cycle %s',
  ($ref) => {
    const document = {
      payload: { $ref: '#/components/schemas/A' },
      components: { schemas: { A: { $ref } } },
    };
    expect(referencePaths(document, ['payload'], '/type')).toEqual([]);
  },
);
