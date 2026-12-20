export function literalGlob(path: string): string {
  return path.replace(/[[\]{}*?]/g, '[$&]');
}

export function codegenOutputPaths(
  root: string,
  projectOutput: string,
  workspaceOutput: string,
): string[] {
  const escaped = literalGlob(workspaceOutput);
  // Nx 23.2 hashes files under a globbed directory only when the output
  // pattern explicitly matches its descendants.
  const descendants = escaped === workspaceOutput ? '' : '/**/*';
  const workspace = `{workspaceRoot}/${escaped}${descendants}`;
  // Nx interpolates projectRoot as raw text, so glob syntax in the root
  // requires an explicitly escaped workspace-relative path.
  return literalGlob(root) === root
    ? [`{projectRoot}/${literalGlob(projectOutput)}${descendants}`, workspace]
    : [workspace];
}
