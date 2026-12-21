import { collectLocalDocuments } from '../config/sources';
import { parseYamlConfig } from '../config/yaml';
import type { ModelConfiguration } from '../config/generated';
import { resolveAsyncApiTool } from './resolve';

type GoField = {
  field: {
    propertyName: string;
    unconstrainedPropertyName: string;
    required: boolean;
    property: { serializationType?: string };
  };
};
type Model = { modelName: string; result: string };

export async function renderModels(
  root: string,
  source: string,
  config: ModelConfiguration,
): Promise<Map<string, string>> {
  collectLocalDocuments('bundle.yaml', (path) =>
    path === 'bundle.yaml' ? source : null,
  );
  const document = parseYamlConfig(source, 'AsyncAPI bundle');
  validatePayloads(document);
  const { GoGenerator, GO_DEFAULT_PRESET, JavaGenerator, JAVA_JACKSON_PRESET } =
    resolveAsyncApiTool(root, '@asyncapi/modelina').load();
  const generator =
    config.language === 'go'
      ? new GoGenerator({
          presets: [
            {
              struct: {
                field(args: GoField) {
                  const declaration: string =
                    GO_DEFAULT_PRESET.struct.field(args);
                  const {
                    propertyName,
                    unconstrainedPropertyName: key,
                    required,
                  } = args.field;
                  if (args.field.property.serializationType === 'unwrap')
                    return declaration + ' `json:"-"`';
                  if (!/^[A-Za-z0-9_. -]+$/.test(key) || key === '-') {
                    throw new Error(
                      'Unsupported Go JSON property name "' + key + '".',
                    );
                  }
                  const type = declaration.slice(propertyName.length + 1);
                  const optional = !required && !type.startsWith('*');
                  const tag = JSON.stringify(
                    key + (required ? '' : ',omitempty'),
                  );
                  return (
                    propertyName +
                    ' ' +
                    (optional ? '*' : '') +
                    type +
                    ' `json:' +
                    tag +
                    '`'
                  );
                },
              },
            },
          ],
        })
      : new JavaGenerator({ presets: [JAVA_JACKSON_PRESET] });
  const models: Model[] = await generator.generateCompleteModels(document, {
    packageName: config.package,
  });
  if (!models.length)
    throw new Error('Modelina did not generate any AsyncAPI models.');
  const names = new Set<string>();
  const rendered = new Map<string, string>();
  for (const { modelName, result } of models) {
    const normalized = modelName.toLowerCase();
    if (
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(modelName) ||
      names.has(normalized) ||
      !result.trim()
    ) {
      throw new Error(
        'Invalid or duplicate generated model "' + modelName + '".',
      );
    }
    names.add(normalized);
    const folder =
      config.language === 'java'
        ? config.package.replaceAll('.', '/') + '/'
        : '';
    rendered.set(
      folder + modelName + (config.language === 'go' ? '.go' : '.java'),
      result,
    );
  }
  return rendered;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function validatePayloads(document: Record<string, unknown>) {
  const seen = new WeakSet<object>();
  const active = new WeakSet<object>();
  const names = new Map<string, object>();
  const lookup = (ref: unknown) => {
    if (typeof ref !== 'string' || !ref.startsWith('#/'))
      throw new Error('Models require local JSON pointer references.');
    return decodeURIComponent(ref.slice(2))
      .split('/')
      .reduce<unknown>((value, part) => {
        const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
        const map = object(value);
        return map && Object.hasOwn(map, key) ? map[key] : undefined;
      }, document);
  };
  function walk(input: unknown, path: string): void {
    if (!input || typeof input !== 'object') return;
    if (active.has(input))
      throw new Error('Cyclic AsyncAPI model reference at ' + path + '.');
    if (seen.has(input)) return;
    active.add(input);
    for (const [key, value] of Object.entries(input)) {
      const next = path + '/' + key;
      if (key === '$ref') {
        const referenced = lookup(value);
        if (!referenced)
          throw new Error(
            'Unresolved AsyncAPI model reference at ' + next + '.',
          );
        walk(referenced, String(value));
      } else {
        walk(value, next);
      }
    }
    active.delete(input);
    seen.add(input);
  }
  walk(document, '#');
  function dereference(
    obj: Record<string, unknown> | undefined,
  ): Record<string, unknown> | undefined {
    while (obj && '$ref' in obj) obj = object(lookup(obj.$ref));
    return obj;
  }
  let count = 0;
  for (const [channelName, spec] of Object.entries(
    object(document.channels) ?? {},
  )) {
    const channel = dereference(object(spec));
    for (const [messageName, value] of Object.entries(
      object(channel?.messages) ?? {},
    )) {
      const message = dereference(object(value));
      const location = channelName + '/' + messageName;
      const payload = dereference(object(message?.payload));
      if (
        !payload ||
        (message?.schemaFormat &&
          !/^application\/(?:schema\+json|vnd\.aai\.asyncapi\+json)(?:;|$)/.test(
            String(message.schemaFormat),
          )) ||
        'schemaFormat' in payload ||
        payload.type !== 'object'
      ) {
        throw new Error(
          'AsyncAPI message "' +
            location +
            '" requires an object JSON schema payload.',
        );
      }
      if (typeof payload.title !== 'string' || !payload.title.trim())
        payload.title =
          typeof message?.name === 'string' ? message.name : messageName;
      const name = String(payload.title)
        .replace(/[^A-Za-z0-9]/g, '')
        .toLowerCase();
      if (
        !name ||
        (names.has(name) &&
          names.get(name) !== payload &&
          JSON.stringify(names.get(name)) !== JSON.stringify(payload))
      ) {
        throw new Error(
          'Missing or conflicting AsyncAPI payload name "' +
            payload.title +
            '" at ' +
            location +
            '.',
        );
      }
      names.set(name, payload);
      count++;
    }
  }
  if (!count)
    throw new Error('No AsyncAPI channel message payloads were found.');
}
