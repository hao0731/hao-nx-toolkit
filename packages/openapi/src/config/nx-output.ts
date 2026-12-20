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
