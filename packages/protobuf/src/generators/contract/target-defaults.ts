import type { NxJsonConfiguration, TargetConfiguration } from '@nx/devkit';
import { minimatch } from 'minimatch';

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
  // Keep the selector markers aligned with Nx's name, tag, and target key classification.
  return /[[|*{}()]/.test(pattern);
}

function matchesProjectGlob(pattern: string, candidates: string[]) {
  // Nx project selectors include dot-prefixed segments, unlike target key globs.
  const matcher = minimatch.makeRe(pattern, { dot: true });
  if (!matcher) throw new Error('Invalid glob pattern ' + pattern);
  return candidates.some(
    (candidate) => candidate === pattern || matcher.test(candidate),
  );
}

function matchesProjectName(name: string, pattern: string) {
  if (name === pattern) return true;
  if (isGlobSelector(pattern)) return matchesProjectGlob(pattern, [name]);
  // A name token also matches before an underscore, but not before a hyphen.
  return new RegExp(`(?<![@a-zA-Z0-9-])${pattern}(?![@a-zA-Z0-9-])`, 'i').test(
    name,
  );
}

function selectsProject(
  selectors: string[],
  { name, root, tags }: TargetContext,
) {
  let included = selectors[0]?.startsWith('!') ?? false;
  for (const selector of selectors) {
    if (!selector || selector.startsWith('nx-cloud:')) continue;
    const excluded = selector.startsWith('!');
    const pattern = excluded ? selector.slice(1) : selector;
    if (pattern === name) {
      included = !excluded;
      continue;
    }

    const separator = pattern.indexOf(':');
    const kind = separator === -1 ? '' : pattern.slice(0, separator);
    const value = pattern.slice(separator + 1);
    let matches = true;
    if (value !== '*') {
      switch (kind) {
        case 'tag':
          matches =
            tags.includes(value) ||
            (isGlobSelector(value) && matchesProjectGlob(value, tags));
          break;
        case 'name':
          matches = matchesProjectName(name, value);
          break;
        case 'directory':
          matches = matchesProjectGlob(value, [root]);
          break;
        default:
          matches =
            matchesProjectName(name, value) ||
            matchesProjectGlob(value, [root]);
      }
    }
    if (matches) included = !excluded;
  }
  return included;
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
      .filter(
        (key) =>
          key !== context.executor &&
          key !== target &&
          isGlobSelector(key) &&
          minimatch(target, key),
      )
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
