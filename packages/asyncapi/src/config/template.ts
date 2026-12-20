import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, posix } from 'node:path';
import { workspacePath } from './files';

export function templateInputs(root: string, template: string) {
  const absolute = workspacePath(root, 'template', template);
  if (!lstatSync(absolute, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(
      'Expected a local AsyncAPI template directory at ' + template + '.',
    );
  }
  const files: string[] = [];
  function walk(directory: string) {
    for (const entry of readdirSync(
      workspacePath(root, 'template', directory),
      { withFileTypes: true },
    )) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const file = posix.join(directory, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) files.push(file);
      else
        throw new Error('AsyncAPI templates require ordinary files: ' + file);
    }
  }
  walk(template);
  for (const file of ['template.cjs', 'parameters.schema.json']) {
    if (!files.includes(posix.join(template, file)))
      throw new Error('Missing AsyncAPI template file ' + file + '.');
  }
  const manifest = posix.join(template, 'package.json');
  const dependencies: Record<string, string> = files.includes(manifest)
    ? (JSON.parse(
        readFileSync(
          workspacePath(root, 'template package manifest', manifest),
          'utf8',
        ),
      ).dependencies ?? {})
    : {};
  for (const [name, version] of Object.entries(dependencies)) {
    if (
      !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name) ||
      !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
    ) {
      throw new Error(
        'AsyncAPI template dependencies require exact npm package versions: ' +
          name,
      );
    }
  }
  return { files: files.sort(), dependencies };
}

export function resolveTemplateModules(
  entry: string,
  dependencies: Record<string, string>,
) {
  const localRequire = createRequire(entry);
  return Object.entries(dependencies)
    .sort(([a], [b]) => (a < b ? -1 : a === b ? 0 : 1))
    .map(([name, version]) => {
      const moduleEntry = localRequire.resolve(name);
      for (
        let directory = dirname(moduleEntry);
        directory !== dirname(directory);
        directory = dirname(directory)
      ) {
        const manifest = join(directory, 'package.json');
        if (!lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) continue;
        const parsed = JSON.parse(readFileSync(manifest, 'utf8'));
        if (parsed.name !== name) continue;
        if (parsed.version !== version) {
          throw new Error(
            'Expected AsyncAPI template dependency ' +
              name +
              '@' +
              version +
              ', found ' +
              parsed.version +
              '.',
          );
        }
        return { name, manifest, moduleEntry };
      }
      throw new Error(
        'Could not locate package metadata for AsyncAPI template dependency ' +
          name +
          '.',
      );
    });
}

export function validateTemplateParameters(
  schema: unknown,
  parameters: Record<string, string>,
) {
  const mapping = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const shape = mapping(schema);
  const properties = mapping(shape?.['properties']);
  const required = shape?.['required'] ?? [];
  if (
    shape?.['type'] !== 'object' ||
    shape['additionalProperties'] !== false ||
    !properties ||
    !Array.isArray(required) ||
    required.some(
      (name) => typeof name !== 'string' || !Object.hasOwn(properties, name),
    ) ||
    Object.keys(shape).some(
      (key) =>
        ![
          '$schema',
          'type',
          'additionalProperties',
          'properties',
          'required',
          'title',
          'description',
        ].includes(key),
    )
  )
    throw new Error(
      'Expected a closed JSON Schema object with string-valued template parameters.',
    );
  for (const name of required) {
    if (!Object.hasOwn(parameters, name))
      throw new Error('Missing template parameter "' + name + '".');
  }
  for (const [name, rule] of Object.entries(properties)) {
    const field = mapping(rule);
    const allowed = field?.['enum'];
    const pattern = field?.['pattern'];
    if (
      field?.['type'] !== 'string' ||
      Object.keys(field).some(
        (key) =>
          !['type', 'pattern', 'enum', 'title', 'description'].includes(key),
      ) ||
      (allowed !== undefined &&
        (!Array.isArray(allowed) ||
          allowed.some((item) => typeof item !== 'string'))) ||
      (pattern !== undefined && typeof pattern !== 'string')
    ) {
      throw new Error(
        'Unsupported schema for template parameter "' + name + '".',
      );
    }
    if (!Object.hasOwn(parameters, name)) continue;
    const value = parameters[name];
    if (
      (Array.isArray(allowed) && !allowed.includes(value)) ||
      (typeof pattern === 'string' && !new RegExp(pattern).test(value))
    ) {
      throw new Error('Invalid template parameter "' + name + '".');
    }
  }
  for (const name of Object.keys(parameters)) {
    if (!Object.hasOwn(properties, name))
      throw new Error('Unknown template parameter "' + name + '".');
  }
}
