import { readDockerRuntime } from '../runtime/docker';
import { checkProjectName, relativePath } from '../generators/locations';

export const codegenManifest = 'protobuf.codegen.json';
export function readCodegenManifest(
  source: string,
  label: string,
  root: string,
) {
  const manifest = JSON.parse(source);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))
    throw new Error(`${label} must be a JSON object.`);
  const {
    contract,
    config,
    outputDirectory,
    generatedMode,
    workingDirectory: cwd,
    additionalInputs: inputs,
    runtime,
  } = manifest;
  const executionRuntime = readRuntime(runtime, label);
  const workingDirectory =
    cwd === undefined
      ? undefined
      : relativePath(cwd, `${label} workingDirectory`);
  if (
    workingDirectory !== undefined &&
    workingDirectory !== '.' &&
    !workingDirectory.split('/').every(portableOutputSegment)
  ) {
    throw new Error(`${label} uses an invalid workingDirectory path.`);
  }
  if (
    workingDirectory
      ?.split('/')
      .some((part) => ['.git', '.nx'].includes(part.toLowerCase()))
  ) {
    throw new Error(`${label} workingDirectory uses a reserved directory.`);
  }
  const additionalInputs = readAdditionalInputs(inputs, label);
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
          !portableOutputSegment(part) ||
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
  assertWorkingDirectoryOutsideOutput(label, workingDirectory, outputPath);
  return {
    runtime: executionRuntime,
    workingDirectory,
    additionalInputs,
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

export function assertWorkingDirectoryOutsideOutput(
  label: string,
  workingDirectory: string | undefined,
  outputPath: string,
  hasProtobufStaging = true,
): void {
  if (
    workingDirectory !== undefined &&
    (containsPath(outputPath, workingDirectory) ||
      (hasProtobufStaging &&
        containsPath(outputPath + '.protobuf-staging', workingDirectory)))
  ) {
    throw new Error(
      `${label} workingDirectory "${workingDirectory}" overlaps generated output or staging for "${outputPath}".`,
    );
  }
}

function containsPath(parent: string, entry: string): boolean {
  const normalized = parent.toLowerCase();
  const comparable = entry.toLowerCase();
  return comparable === normalized || comparable.startsWith(normalized + '/');
}

export function readRuntime(input: unknown, label: string) {
  if (input === undefined) return;
  if (
    input &&
    typeof input === 'object' &&
    'type' in input &&
    input.type === 'docker'
  ) {
    return readDockerRuntime(input);
  }
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !('type' in input) ||
    input.type !== 'local' ||
    Object.keys(input).length !== 1
  ) {
    throw new Error(`${label} runtime must have type "local" or "docker".`);
  }
  return { type: 'local' as const };
}

function readAdditionalInputs(input: unknown, label: string): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) {
    throw new Error(
      `${label} additionalInputs must be an array of file paths or globs.`,
    );
  }
  for (const value of input as unknown[]) {
    const match =
      typeof value === 'string' &&
      /^\{(?:workspaceRoot|projectRoot)\}\/([^!{}]+)$/.exec(value);
    if (
      !match ||
      match[1].startsWith('/') ||
      [...match[1]].some((character) => character.charCodeAt(0) < 32)
    ) {
      throw new Error(
        `${label} additionalInputs must use positive workspace or project file paths.`,
      );
    }
    relativePath(match[1], `${label} additionalInputs`);
  }
  return [...new Set(input as string[])];
}

export function portableOutputSegment(part: string): boolean {
  return (
    !/[<>|"*?]/.test(part) &&
    ![...part].some((character) => character.charCodeAt(0) < 32) &&
    !/[. ]$/.test(part) &&
    !/^(con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
  );
}
