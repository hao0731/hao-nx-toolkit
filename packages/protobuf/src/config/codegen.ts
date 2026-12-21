import { checkProjectName, relativePath } from '../generators/locations';

export const codegenManifest = 'protobuf.codegen.json';
export function readCodegenManifest(
  source: string,
  label: string,
  root: string,
) {
  const { contract, config, outputDirectory, generatedMode } =
    JSON.parse(source);
  checkProjectName(contract);
  const template = relativePath(config, `${label} config`);
  const output = relativePath(outputDirectory, `${label} outputDirectory`);
  if (
    !/\.ya?ml$/.test(template) ||
    output === '.' ||
    output
      .split('/')
      .some(
        (part) =>
          part.startsWith('.') ||
          /[<>|"*?]/.test(part) ||
          [...part].some((character) => character.charCodeAt(0) < 32) ||
          /[. ]$/.test(part) ||
          /^(con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) ||
          [
            'node_modules',
            'project.json',
            'package.json',
            codegenManifest,
          ].includes(part.toLowerCase()),
      ) ||
    overlaps(template, output)
  ) {
    throw new Error(
      `${label} needs a Buf YAML template and a separate output directory.`,
    );
  }
  if (generatedMode !== 'committed' && generatedMode !== 'ephemeral') {
    throw new Error(`${label} generatedMode must be committed or ephemeral.`);
  }
  const outputPath = root + '/' + output;
  if (
    outputPath
      .split('/')
      .some((part) =>
        ['.git', '.nx', 'node_modules'].includes(part.toLowerCase()),
      )
  ) {
    throw new Error(
      `${label} output "${outputPath}" must be outside reserved directories.`,
    );
  }
  return {
    contract: contract as string,
    template,
    output,
    outputPath,
    generatedMode,
  };
}

export function overlaps(left: string, right: string): boolean {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}
