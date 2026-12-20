import { posix } from 'node:path';
import { relativePath } from '../generators/locations';
import { parseYamlConfig } from './yaml';

export const goPlugins = {
  'protoc-gen-go': '1.36.11',
  'protoc-gen-go-grpc': '1.6.1',
} as const;

export function readLocalTemplate(
  source: string,
  label: string,
  output: string,
) {
  const template = parseYamlConfig(source, label);
  if (
    template.version !== 'v2' ||
    !Array.isArray(template.plugins) ||
    !template.plugins.length ||
    Object.hasOwn(template, 'inputs')
  ) {
    throw new Error(
      `${label} needs a Buf v2 template with local plugins and no inputs override.`,
    );
  }
  const plugins = template.plugins.map((value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`Invalid plugin in ${label}.`);
    }
    const plugin = value as Record<string, unknown>;
    const command = plugin.local;
    if (
      'remote' in plugin ||
      'protoc_builtin' in plugin ||
      typeof command !== 'string' ||
      !Object.hasOwn(goPlugins, command)
    ) {
      throw new Error(
        `${label} requires supported local plugins: protoc-gen-go or protoc-gen-go-grpc.`,
      );
    }
    const out = relativePath(plugin.out as string, `${label} plugin out`);
    if (out !== output && !out.startsWith(output + '/')) {
      throw new Error(`${label} plugin out must stay inside "${output}".`);
    }
    if (posix.normalize(out) !== out)
      throw new Error(`Invalid plugin output in ${label}.`);
    return { ...plugin, local: command as keyof typeof goPlugins, out };
  });
  return { ...template, plugins };
}
