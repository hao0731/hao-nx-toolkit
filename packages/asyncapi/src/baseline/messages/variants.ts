import { schemaValuesEqual } from '../schema/equality';
import { record, resolveSchema, type ResolvedOperation } from './uses';

type Document = Record<string, unknown>;

export function selectedVariants(document: Document, use: ResolvedOperation) {
  const messages = new Map(use.messages);
  const names = use.selection?.flatMap(({ names }) => names) ?? [
    ...messages.keys(),
  ];
  return new Map(
    names.map((name) => {
      const message = messages.get(name);
      return [
        use.messageIdentities.get(name),
        {
          payload: record(resolveSchema(document, message?.payload)),
          headers: record(resolveSchema(document, message?.headers)),
        },
      ] as const;
    }),
  );
}

const jsonTypes = new Set([
  'array',
  'boolean',
  'integer',
  'null',
  'number',
  'object',
  'string',
]);

function types(schema: Document): string[] | undefined {
  const values = Array.isArray(schema.type) ? schema.type : [schema.type];
  return values.length && values.every((value) => jsonTypes.has(value))
    ? values
    : undefined;
}

function literals(schema: Document): unknown[] | undefined {
  if (Object.hasOwn(schema, 'const')) return [schema.const];
  return Array.isArray(schema.enum) ? schema.enum : undefined;
}

function disjoint(left?: Document, right?: Document): boolean {
  if (!left || !right) return false;
  if (left.schemaFormat !== undefined || right.schemaFormat !== undefined)
    return false;
  const leftTypes = types(left);
  const rightTypes = types(right);
  if (
    leftTypes &&
    rightTypes &&
    leftTypes.every((a) =>
      rightTypes.every(
        (b) =>
          a !== b &&
          !(
            (a === 'number' && b === 'integer') ||
            (a === 'integer' && b === 'number')
          ),
      ),
    )
  )
    return true;

  const leftValues = literals(left);
  const rightValues = literals(right);
  return (
    leftValues !== undefined &&
    rightValues !== undefined &&
    leftValues.every((a) => rightValues.every((b) => !schemaValuesEqual(a, b)))
  );
}

function distinctTag(left?: Document, right?: Document) {
  if (left?.type !== 'object' || right?.type !== 'object') return false;
  if (!Array.isArray(left.required) || !Array.isArray(right.required))
    return false;
  const rightRequired = new Set(right.required);
  const leftProperties = record(left.properties);
  const rightProperties = record(right.properties);
  return left.required.some(
    (name) =>
      typeof name === 'string' &&
      rightRequired.has(name) &&
      disjoint(record(leftProperties?.[name]), record(rightProperties?.[name])),
  );
}

type Variants = ReturnType<typeof selectedVariants>;
type Identity = string | undefined;

export function overlappingChanges(before: Variants, after: Variants) {
  const removed = new Set<Identity>();
  const added = new Set<Identity>();
  const possibleReplacements = new Set<Identity>();
  for (const [oldId, oldMessage] of before) {
    for (const [newId, newMessage] of after) {
      if (oldId === newId || (after.has(oldId) && before.has(newId))) continue;
      if (
        !disjoint(oldMessage.payload, newMessage.payload) &&
        !distinctTag(oldMessage.payload, newMessage.payload) &&
        !distinctTag(oldMessage.headers, newMessage.headers)
      ) {
        if (!after.has(oldId)) removed.add(oldId);
        if (!before.has(newId)) {
          added.add(newId);
          if (!after.has(oldId)) possibleReplacements.add(oldId);
        }
      }
    }
  }
  return { removed, added, possibleReplacements };
}
