import { effectiveSchemaFormat } from '../formats/registry';
import { localPointer, referenceValue } from '../payload-references';
import { pointer, pointerSegment } from '../pointer';
import { record } from './uses';

const schemaLists = ['allOf', 'anyOf', 'oneOf'];
const schemaMaps = ['properties', 'patternProperties', 'dependencies'];
const schemaChildren = [
  'additionalProperties',
  'additionalItems',
  'contains',
  'propertyNames',
  'not',
  'if',
  'then',
  'else',
];

export function messageSchemaDefinitionPaths(
  document: Record<string, unknown>,
  messagePaths: ReadonlySet<string>,
) {
  const paths = new Set<string>();
  const seen = new WeakSet<object>();
  let remaining = 8192;

  function visit(value: unknown, depth = 0) {
    if (depth > 128 || remaining <= 0) return;
    const schema = record(value);
    if (!schema || seen.has(schema)) return;
    seen.add(schema);
    remaining--;
    const visitChild = (child: unknown) => visit(child, depth + 1);
    if (typeof schema.$ref === 'string') {
      const target = localPointer(schema.$ref);
      if (!target) return;
      const definition = referenceValue(document, target);
      if (
        definition !== undefined &&
        target.length === 3 &&
        target[0] === 'components' &&
        target[1] === 'schemas'
      )
        paths.add(target.map(pointer).join(''));
      visitChild(definition);
      return;
    }

    if (typeof schema.schemaFormat === 'string') {
      if (effectiveSchemaFormat(schema.schemaFormat).dialect)
        visitChild(schema.schema);
      return;
    }

    // Follow schema positions. A $ref in examples, defaults, or an unused
    // local definition does not make its target part of the payload.
    for (const key of schemaLists) {
      const children = schema[key];
      if (Array.isArray(children)) children.forEach(visitChild);
    }
    for (const key of schemaMaps) {
      Object.values(record(schema[key]) ?? {}).forEach(visitChild);
    }
    for (const key of schemaChildren) visitChild(schema[key]);
    if (Array.isArray(schema.items)) schema.items.forEach(visitChild);
    else visitChild(schema.items);
  }

  for (const path of messagePaths) {
    const message = record(
      referenceValue(document, path.slice(1).split('/').map(pointerSegment)),
    );
    visit(message?.payload);
    visit(message?.headers);
  }
  return paths;
}
