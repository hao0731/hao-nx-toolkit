export function literalGlob(path: string): string {
  // Nx 23.2 cannot match these characters literally in a dependent output
  // filter. Match one character at those positions, keeping the rest specific.
  return path.replace(/[[\]{}()*?!]/g, (character) =>
    '()!'.includes(character) ? '?' : `[${character}]`,
  );
}

function escapeOutputGlob(path: string): string {
  return path.replace(/[[\]{}*?]/g, '[$&]');
}

export function assertSupportedOutputPath(path: string): void {
  // Nx 23.2 can interpret a leading bang as workspace-wide negation and fails
  // to capture directories containing literal parentheses.
  if (path.startsWith('!') || /[()]/.test(path)) {
    throw new Error(
      `OpenAPI Go output directory "${path}" cannot be safely cached on Nx 23.2. Choose a workspace-relative output path that does not start with "!" or contain parentheses.`,
    );
  }
}

export function codegenOutputPaths(
  root: string,
  projectOutput: string,
  workspaceOutput: string,
): string[] {
  assertSupportedOutputPath(workspaceOutput);
  const escaped = escapeOutputGlob(workspaceOutput);
  // Nx 23.2 hashes files under a globbed directory only when the output
  // pattern explicitly matches its descendants.
  const descendants = escaped === workspaceOutput ? '' : '/**/*';
  // Anchor an escaped first path component to satisfy Nx output validation.
  const anchor =
    escaped.split('/')[0] === workspaceOutput.split('/')[0] ? '' : './';
  const workspace = `{workspaceRoot}/${anchor}${escaped}${descendants}`;
  // Nx interpolates projectRoot as raw text. Use the escaped workspace path
  // when the root contains glob syntax or the project-relative output starts with "!".
  return escapeOutputGlob(root) === root && !projectOutput.startsWith('!')
    ? [
        `{projectRoot}/${escapeOutputGlob(projectOutput)}${descendants}`,
        workspace,
      ]
    : [workspace];
}
