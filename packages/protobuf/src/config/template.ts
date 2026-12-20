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
    if ('remote' in plugin || 'protoc_path' in plugin) {
      throw new Error(`${label} requires local tools resolved from PATH.`);
    }
    const out = relativePath(plugin.out as string, `${label} plugin out`);
    if (out !== output && !out.startsWith(output + '/')) {
      throw new Error(`${label} plugin out must stay inside "${output}".`);
    }
    if (posix.normalize(out) !== out)
      throw new Error(`Invalid plugin output in ${label}.`);
    const command = plugin.local;
    if (plugin.protoc_builtin === 'java' && !('local' in plugin)) {
      return { ...plugin, protoc_builtin: 'java' as const, out };
    }
    const local = typeof command === 'string' ? [command] : command;
    if (
      !('protoc_builtin' in plugin) &&
      Array.isArray(local) &&
      typeof local[0] === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(local[0]) &&
      local.every(
        (argument) => typeof argument === 'string' && !argument.includes('\0'),
      )
    ) {
      const [program, ...args] = local as [string, ...string[]];
      return {
        ...plugin,
        local: [program, ...args] as [string, ...string[]],
        out,
      };
    }
    throw new Error(
      `${label} requires a local executable name from PATH or protoc_builtin: java.`,
    );
  });
  return { ...template, plugins };
}

export type TemplatePlugin = ReturnType<
  typeof readLocalTemplate
>['plugins'][number];

export function generatorTool(plugin: TemplatePlugin): string {
  return 'protoc_builtin' in plugin ? 'protoc' : plugin.local[0];
}

export function isPinnedGenerator(plugin: TemplatePlugin): boolean {
  if ('protoc_builtin' in plugin) return true;
  const [program, ...args] = plugin.local;
  return (
    args.length === 0 &&
    (Object.hasOwn(goPlugins, program) || program === 'protoc-gen-grpc-java')
  );
}
