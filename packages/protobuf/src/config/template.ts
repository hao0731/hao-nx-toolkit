import { relativePath } from '../generators/locations';
import { portableOutputSegment } from './codegen';
import { parseYamlConfig } from './yaml';

export const goPlugins = {
  'protoc-gen-go': '1.36.11',
  'protoc-gen-go-grpc': '1.6.1',
} as const;

// Buf manages staged outputs, but protoc flags can write additional files directly.
const safeProtocArguments = new Set([
  '--experimental_allow_proto3_optional',
  '--experimental_editions',
  '--fatal_warnings',
]);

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
    if ('remote' in plugin) {
      throw new Error(`${label} requires local tools.`);
    }
    const out = relativePath(plugin.out as string, `${label} plugin out`);
    if (out !== output && !out.startsWith(output + '/')) {
      throw new Error(`${label} plugin out must stay inside "${output}".`);
    }
    if (!out.split('/').every(portableOutputSegment))
      throw new Error(`Invalid plugin output in ${label}.`);
    const command = plugin.local;
    if (plugin.protoc_builtin === 'java' && !('local' in plugin)) {
      const value = plugin.protoc_path;
      const command = typeof value === 'string' ? [value] : value;
      if (value !== undefined && !isArguments(command)) {
        throw new Error(
          `${label} requires an executable path for protoc_path.`,
        );
      }
      if (
        isArguments(command) &&
        command.slice(1).some((argument) => !safeProtocArguments.has(argument))
      ) {
        throw new Error(
          `${label} has an unsupported protoc_path argument. Use only ${[...safeProtocArguments].join(', ')}.`,
        );
      }
      return {
        ...plugin,
        protoc_builtin: 'java' as const,
        ...(value !== undefined
          ? { protoc_path: value as string | [string, ...string[]] }
          : {}),
        out,
      };
    }
    const local = typeof command === 'string' ? [command] : command;
    if (
      !('protoc_builtin' in plugin) &&
      !('protoc_path' in plugin) &&
      isArguments(local)
    ) {
      return { ...plugin, local, out };
    }
    throw new Error(
      `${label} requires a local executable or protoc_builtin: java.`,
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
  if ('protoc_builtin' in plugin) return plugin.protoc_path === undefined;
  const [program, ...args] = plugin.local;
  return (
    args.length === 0 &&
    (Object.hasOwn(goPlugins, program) || program === 'protoc-gen-grpc-java')
  );
}

function isArguments(value: unknown): value is [string, ...string[]] {
  return (
    Array.isArray(value) &&
    typeof value[0] === 'string' &&
    value[0].trim().length > 0 &&
    value.every(
      (argument) => typeof argument === 'string' && !argument.includes('\0'),
    )
  );
}

export function executableFromPath(program: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(program);
}
