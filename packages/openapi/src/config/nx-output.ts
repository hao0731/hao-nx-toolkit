import type { TargetConfiguration } from '@nx/devkit';
import { posix } from 'node:path';
import { normalizeRelativePath } from './paths';

export function escapeNxOutputPath(path: string): string {
  const escaped = path.replace(/[[\]{}()*?]/g, '[$&]').replace(/^!/, '{!}');
  // Explicitly anchor literal patterns when an escaped first segment would
  // otherwise trip Nx's workspace-wide glob guard.
  return escaped.split('/')[0] === path.split('/')[0]
    ? escaped
    : './' + escaped;
}

/** An Nx output is a glob, but the executor must write to one literal path. */
export function readNxOutputPath(pattern: string, label: string): string {
  const relativePattern = pattern.replace(/^\.\//, '');
  const path = relativePattern
    .replace(/^\{!\}/, '!')
    .replace(/\[([[\]{}()*?])\]/g, '$1');
  if (escapeNxOutputPath(path).replace(/^\.\//, '') !== relativePattern) {
    throw new Error(
      `${label} must identify one literal bundle file. Remove the outputs override and set bundleDirectory in nx.json instead.`,
    );
  }
  return path;
}

/** Read a named output or a glob covering all descendants of a named directory. */
export function declaredOutputLocation(
  output: string,
  projectRoot: string,
  target: TargetConfiguration,
): string | undefined {
  const option = /^\{options\.([\w.-]+)\}$/.exec(output)?.[1];
  if (option) {
    let value: unknown = target.options;
    for (const part of option.split('.')) {
      value =
        value && typeof value === 'object' && Object.hasOwn(value, part)
          ? (value as Record<string, unknown>)[part]
          : undefined;
    }
    if (typeof value !== 'string' || value.includes('{options.'))
      return undefined;
    output = value;
  }
  if (output.startsWith('!')) return undefined;
  const projectRelative = output.startsWith('{projectRoot}/');
  const pattern = output
    .replace(/^\{(?:workspaceRoot|projectRoot)\}\//, '')
    .replace(/\/\*\*(?:\/\*)?$/, '');
  try {
    // Other Nx targets may declare ordinary parentheses in literal paths.
    // Keep escaped tokens intact and leave extglob patterns unrecognized.
    const literalPattern = /[?*+@!]\(/.test(pattern)
      ? pattern
      : pattern.replace(/\[([[\]{}()*?])\]|[()]/g, (token, escaped) =>
          escaped === undefined ? `[${token}]` : token,
        );
    const path = readNxOutputPath(literalPattern, 'Nx output');
    return normalizeRelativePath(
      projectRelative ? posix.join(projectRoot, path) : path,
      'Nx output',
    );
  } catch {
    // A general glob does not claim its common ancestor. Only literal output
    // locations and complete subtrees can be compared with paths not yet built.
    return undefined;
  }
}
