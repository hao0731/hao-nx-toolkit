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
  // yaml throws plain ReferenceError for both invalid alias cases.
  // Match these failures here so other ReferenceErrors still escape.
  try {
    return document.toJS({ maxAliasCount: 100 });
  } catch (cause) {
    if (cause instanceof ReferenceError) {
      if (
        cause.message.startsWith(
          'Unresolved alias (the anchor must be set before the alias): ',
        )
      ) {
        throw new Error(`${path}: ${cause.message}`, { cause });
      }
      if (
        cause.message ===
        'Excessive alias count indicates a resource exhaustion attack'
      ) {
        throw new Error(
          `${path}: Excessive alias count. Reduce the number of YAML aliases.`,
          { cause },
        );
      }
    }
    throw cause;
  }
}
