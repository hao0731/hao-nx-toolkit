const defaultFormat = 'application/vnd.aai.asyncapi+json;version=3.0.0';

const dialects = new Map([
  ['application/vnd.aai.asyncapi;version=3.0.0', 'asyncapi-3.0.0'],
  [defaultFormat, 'asyncapi-3.0.0'],
  ['application/vnd.aai.asyncapi+yaml;version=3.0.0', 'asyncapi-3.0.0'],
  ['application/schema+json;version=draft-07', 'json-schema-draft-07'],
  ['application/schema+yaml;version=draft-07', 'json-schema-draft-07'],
]);

export function effectiveSchemaFormat(declared = defaultFormat) {
  return { mediaType: declared, dialect: dialects.get(declared) };
}

type SchemaFormat = ReturnType<typeof effectiveSchemaFormat>;

export interface SchemaFormats {
  before: SchemaFormat;
  after: SchemaFormat;
}

export function unresolvedSchemaFormat({ before, after }: SchemaFormats) {
  const unsupported = [
    ...new Set(
      [before, after]
        .filter(({ dialect }) => !dialect)
        .map(({ mediaType }) => mediaType),
    ),
  ];
  if (unsupported.length) {
    return {
      ruleId: 'payload-format-unsupported',
      reason: `No payload analyzer supports ${unsupported.map((format) => '"' + format + '"').join(' or ')}.`,
    };
  }
  if (before.dialect !== after.dialect) {
    return {
      ruleId: 'payload-dialect-changed',
      reason: `The payload uses different schema dialects (${before.dialect} to ${after.dialect}). Containment across dialects could not be established.`,
    };
  }
  return undefined;
}
