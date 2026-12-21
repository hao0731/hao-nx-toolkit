import { isMap, parseDocument } from 'yaml';

export function parseYamlConfig(
  source: string,
  path: string,
): Record<string, unknown> {
  const document = parseDocument(source, {
    stringKeys: true,
    uniqueKeys: true,
  });
  if (document.errors.length > 0) {
    throw new Error(
      path + ': ' + document.errors.map((error) => error.message).join('\n'),
    );
  }
  if (!isMap(document.contents)) {
    throw new Error(path + ' must contain a YAML mapping');
  }
  return document.toJS({ maxAliasCount: 100 });
}
