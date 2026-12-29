export const corpusId = 'asyncapi-v3-compatibility-1';
export const sharedEnum = {
  id: 'shared-enum',
  cohort: 'common',
  before: { type: 'string', enum: ['booked'] },
  after: { type: 'string', enum: ['booked', 'cancelled'] },
  expected: { send: 'breaking', receive: 'compatible' },
  reason:
    'A new cancellation output is rejected by the earlier receiver, while the new receiver still accepts booked.',
  supportedExpectation: true,
};
const string = { type: 'string' };
const integer = { type: 'integer' };
const number = { type: 'number' };
const object = { type: 'object' };
const array = { type: 'array', items: integer };
const requiredId = { ...object, properties: { id: string } };
const tag = (name) => ({
  ...object,
  required: ['kind'],
  properties: { kind: { const: name } },
});

function caseOf(id, cohort, before, after, expected, reason, extra = {}) {
  const labels = { B: 'breaking', C: 'compatible', R: 'review' };
  return {
    id,
    cohort,
    before,
    after,
    reason,
    expected: { send: labels[expected[0]], receive: labels[expected[1]] },
    supportedExpectation: !expected.includes('R'),
    ...extra,
  };
}

export const cases = [
  sharedEnum,
  caseOf(
    'changed-type',
    'common',
    string,
    integer,
    'BB',
    'A text value and an integer are distinct JSON types.',
  ),
  caseOf(
    'numeric-widening',
    'common',
    integer,
    number,
    'BC',
    'A fraction such as 0.5 was excluded before.',
  ),
  caseOf(
    'integer-bound',
    'common',
    { ...integer, minimum: 0 },
    { ...integer, minimum: 5 },
    'CB',
    'The new minimum rejects 0.',
  ),
  caseOf(
    'equivalent-integer-bound',
    'common',
    { ...integer, exclusiveMaximum: 11 },
    { ...integer, maximum: 10 },
    'CC',
    'Both stop at the same greatest integer.',
  ),
  caseOf(
    'decimal-step',
    'common',
    { ...number, multipleOf: 0.25 },
    { ...number, multipleOf: 0.5 },
    'CB',
    '0.25 remains an allowed baseline value only.',
  ),
  caseOf(
    'text-length',
    'common',
    { ...string, maxLength: 10 },
    { ...string, maxLength: 12 },
    'BC',
    'Eleven characters become admissible.',
  ),
  caseOf(
    'required-key',
    'common',
    requiredId,
    { ...requiredId, required: ['id'] },
    'CB',
    'An object without id is excluded.',
  ),
  caseOf(
    'enum-equivalence',
    'common',
    { ...string, enum: ['created', 'shipped'] },
    { ...string, enum: ['shipped', 'created'] },
    'CC',
    'Order does not change the values in an enum.',
  ),
  caseOf(
    'closed-object',
    'common',
    object,
    { ...object, additionalProperties: false },
    'CB',
    'An object with an extra key was admissible before.',
  ),
  caseOf(
    'array-size',
    'common',
    { ...array, maxItems: 2 },
    { ...array, maxItems: 3 },
    'BC',
    'Three integers become admissible.',
  ),
  caseOf(
    'unique-batch',
    'common',
    array,
    { ...array, uniqueItems: true },
    'CB',
    'The new restriction rejects a repeated ID.',
  ),
  caseOf(
    'annotation',
    'common',
    string,
    { ...string, description: 'A message identifier' },
    'CC',
    'A description does not constrain values.',
  ),
  caseOf(
    'array-item-type',
    'common',
    array,
    { ...array, items: string },
    'BB',
    'Only the integer array admits [1] and only the string array admits ["A"].',
  ),
  caseOf(
    'combined-constraints',
    'extended',
    { ...integer, minimum: 0, multipleOf: 2, maximum: 10 },
    { ...integer, minimum: 0, multipleOf: 2, maximum: 11 },
    'CC',
    'Both admit exactly 0, 2, 4, 6, 8, and 10.',
  ),
  caseOf(
    'required-count',
    'extended',
    { ...object, minProperties: 1 },
    { ...object, minProperties: 2 },
    'CB',
    'One additional key satisfies the baseline only.',
  ),
  caseOf(
    'typed-additional-properties',
    'extended',
    { ...object, additionalProperties: number },
    { ...object, additionalProperties: integer },
    'CB',
    'A fractional undeclared property becomes invalid.',
  ),
  caseOf(
    'constant-to-enum',
    'extended',
    { const: 'created' },
    { enum: ['created'] },
    'CC',
    'Both admit the same single string.',
  ),
  caseOf(
    'scalar-union',
    'extended',
    { type: ['integer', 'null'] },
    { type: ['number', 'null'] },
    'BC',
    '0.5 fits the new number branch alone.',
  ),
  caseOf(
    'intersection',
    'extended',
    { allOf: [integer, { minimum: 0 }] },
    { allOf: [integer, { minimum: 0 }, { maximum: 10 }] },
    'CB',
    '11 meets the older combined restrictions only.',
  ),
  caseOf(
    'redundant-branch',
    'extended',
    { anyOf: [string, number] },
    { anyOf: [string, number, integer] },
    'CC',
    'The numeric branch already includes integers.',
  ),
  caseOf(
    'disjoint-variant',
    'extended',
    { oneOf: [tag('created'), tag('shipped')] },
    { oneOf: [tag('created'), tag('shipped'), tag('cancelled')] },
    'BC',
    'Cancellation is a new mutually exclusive variant.',
  ),
  caseOf(
    'overlapping-branches',
    'extended',
    { oneOf: [integer, string] },
    { oneOf: [integer, string, number] },
    'RR',
    'The supported oneOf subset requires disjoint branches. Integer 1 now matches twice and 0.5 matches only the new branch.',
  ),
  caseOf(
    'pattern-change',
    'extended',
    { ...string, pattern: '^[A-Z]+$' },
    { ...string, pattern: '^[A-Z0-9]+$' },
    'RR',
    'Regular expression containment is outside the supported subset.',
  ),
  caseOf(
    'conditional-change',
    'extended',
    {
      ...requiredId,
      if: { required: ['id'] },
      then: { properties: { id: { maxLength: 5 } } },
    },
    {
      ...requiredId,
      if: { required: ['id'] },
      then: { properties: { id: { maxLength: 10 } } },
    },
    'RR',
    'Conditional schema containment is outside the supported subset.',
  ),
  caseOf(
    'native-selection-disagreement',
    'extended',
    object,
    { anyOf: [object, integer] },
    'BC',
    'Integer 1 becomes a new message variant. Native diff 0.6.1 treats the explicit selection addition as non-breaking.',
    { selection: true },
  ),
  caseOf(
    'required-header',
    'extended',
    requiredId,
    { ...requiredId, required: ['id'] },
    'CB',
    'An event missing the formerly optional header still satisfies the baseline.',
    { header: true },
  ),
  caseOf(
    'json-schema-draft-07',
    'extended',
    { ...string, enum: ['open'] },
    { ...string, enum: ['open', 'closed'] },
    'BC',
    'The new enum value can reach a baseline receiver using the declared Draft 07 dialect.',
    { schemaFormat: 'application/schema+json;version=draft-07' },
  ),
];

export function makePair(entries) {
  const document = (revision) => ({
    asyncapi: '3.0.0',
    info: { title: 'Compatibility fixtures', version: '1.0.0' },
    channels: Object.fromEntries(
      entries.map(({ id, selection }) => [
        id,
        {
          address: id,
          messages: {
            event: { $ref: '#/components/messages/' + id },
            ...(selection ? { extra: { payload: integer } } : {}),
          },
        },
      ]),
    ),
    operations: Object.fromEntries(
      entries.flatMap(({ id, selection }) =>
        ['send', 'receive'].map((direction) => [
          id + '-' + direction,
          {
            action: direction,
            channel: { $ref: '#/channels/' + id },
            messages: [
              { $ref: '#/channels/' + id + '/messages/event' },
              ...(selection && revision === 'after'
                ? [{ $ref: '#/channels/' + id + '/messages/extra' }]
                : []),
            ],
          },
        ]),
      ),
    ),
    components: {
      messages: Object.fromEntries(
        entries.map(({ id, header, schemaFormat }) => {
          const ref = { $ref: '#/components/schemas/' + id };
          const payload = schemaFormat ? { schemaFormat, schema: ref } : ref;
          return [
            id,
            header
              ? { name: id, headers: ref, payload: string }
              : { name: id, payload },
          ];
        }),
      ),
      schemas: Object.fromEntries(
        entries.map((item) => [
          item.id,
          item.selection ? object : item[revision],
        ]),
      ),
    },
  });
  return {
    before: document('before'),
    after: document('after'),
    payloads: new Map(
      entries.flatMap((entry) =>
        ['send', 'receive'].map((direction) => [
          entry.id + '-' + direction,
          entry,
        ]),
      ),
    ),
    rows: entries.flatMap(
      ({ id, cohort, expected, reason, supportedExpectation }) =>
        ['send', 'receive'].map((direction) => ({
          id: id + '-' + direction,
          operation: id + '-' + direction,
          channel: id,
          cohort,
          direction,
          expected: expected[direction],
          reason,
          supportedExpectation,
        })),
    ),
  };
}
