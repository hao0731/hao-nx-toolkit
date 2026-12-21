import type { NxJsonConfiguration, TargetConfiguration } from '@nx/devkit';
import { matchesGlob } from 'node:path';

type Defaults = NonNullable<NxJsonConfiguration['targetDefaults']>;
type DefaultEntry = Extract<Defaults[string], unknown[]>[number];

interface TargetContext {
  name: string;
  root: string;
  tags: string[];
  plugin: string | undefined;
  executor: string;
}

function isGlobSelector(pattern: string) {
  // Nx classifies name and tag selectors before attempting any glob matching.
  return [...'*|{}()['].some((marker) => pattern.includes(marker));
}

function matchesProjectName(name: string, pattern: string) {
  // Nx also accepts a name token, e.g. "shipping" selects "shipping_contract".
  if (name === pattern) return true;
  if (isGlobSelector(pattern)) return matchesGlob(name, pattern);
  return new RegExp(`(?<![@a-zA-Z0-9-])${pattern}(?![@a-zA-Z0-9-])`, 'i').test(
    name,
  );
}

function selectsProject(patterns: string[], context: TargetContext) {
  let selected = patterns[0]?.startsWith('!') ?? false;
  for (const pattern of patterns) {
    const excludes = pattern.startsWith('!');
    const value = excludes ? pattern.slice(1) : pattern;
    if (!value || value.startsWith('nx-cloud:')) continue;
    const separator = value.indexOf(':');
    const kind = value.slice(0, separator);
    const filter = value.slice(separator + 1);
    const matches =
      value === context.name ||
      filter === '*' ||
      (kind === 'tag' &&
        (context.tags.includes(filter) ||
          (isGlobSelector(filter) &&
            context.tags.some((tag) => matchesGlob(tag, filter))))) ||
      (kind === 'name' && matchesProjectName(context.name, filter)) ||
      (kind === 'directory' && matchesGlob(context.root, filter)) ||
      (!['tag', 'name', 'directory'].includes(kind) &&
        (matchesProjectName(context.name, filter) ||
          matchesGlob(context.root, filter)));
    if (matches) selected = !excludes;
  }
  return selected;
}

function applies({ filter }: DefaultEntry, context: TargetContext) {
  return (
    !filter ||
    ((!filter.plugin || filter.plugin === context.plugin) &&
      (!filter.executor || filter.executor === context.executor) &&
      (!filter.projects || selectsProject(filter.projects, context)))
  );
}

/** Resolve Nx's executor, name, and most-specific glob precedence. */
export function matchingDefaults(
  defaults: Defaults,
  target: string,
  context: TargetContext,
): DefaultEntry[] {
  const keys = [
    context.executor,
    target,
    ...Object.keys(defaults)
      .filter((key) => key !== target && matchesGlob(target, key))
      .sort((a, b) => b.length - a.length),
  ];
  for (const key of keys) {
    if (!Object.hasOwn(defaults, key)) continue;
    const entry = defaults[key];
    const selected = Array.isArray(entry)
      ? entry.filter((item) => applies(item, context))
      : [entry];
    if (selected.length)
      return selected.filter(
        (item) =>
          !item.command &&
          (!item.executor || item.executor === context.executor),
      );
  }
  return [];
}

/** Apply the fields that matter to the contract graph validator. */
export function mergeContractTarget<T extends TargetConfiguration>(
  base: T,
  layer: Partial<TargetConfiguration>,
): T {
  const keys = Object.keys(layer);
  const spread = keys.indexOf('...');
  const overrides = (key: keyof TargetConfiguration) =>
    layer[key] !== undefined &&
    (spread < 0 || keys.indexOf(key) > spread || base[key] === undefined);
  const merged = { ...base };
  for (const key of [
    'cache',
    'continuous',
    'inputs',
    'outputs',
    'dependsOn',
  ] as const) {
    if (!overrides(key)) continue;
    Object.assign(merged, {
      [key]: Array.isArray(layer[key])
        ? layer[key].flatMap((item) =>
            item === '...' ? (base[key] ?? []) : [item],
          )
        : layer[key],
    });
  }
  if (layer.options) {
    const entries = Object.keys(layer.options);
    const position = entries.indexOf('...');
    if (
      layer.options.outputPath !== undefined &&
      (position < 0 ||
        entries.indexOf('outputPath') > position ||
        base.options?.outputPath === undefined)
    )
      merged.options = {
        ...base.options,
        outputPath: layer.options.outputPath,
      };
  }
  return merged;
}
