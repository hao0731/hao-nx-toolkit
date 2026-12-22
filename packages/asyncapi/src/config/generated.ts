import { posix } from 'node:path';
import { projectName, relativePath } from '../generators/paths';

export const codegenManifest = 'asyncapi.codegen.json';
export const generatedSchema = '@hao-nx-toolkit/asyncapi/codegen.schema.json';

interface GeneratedOutput {
  contract: string;
  outputDirectory: string;
  generatedMode: 'committed' | 'ephemeral';
}

export interface ModelConfiguration extends GeneratedOutput {
  mode: 'models';
  language: 'go' | 'java';
  package: string;
}

export interface TemplateConfiguration extends GeneratedOutput {
  mode: 'template';
  template: string;
  parameters: Record<string, string>;
  modelProject?: string;
}

export type GeneratedConfiguration = ModelConfiguration | TemplateConfiguration;

export function parseGeneratedConfiguration(
  input: unknown,
): GeneratedConfiguration {
  const value = input as Partial<TemplateConfiguration> | undefined;
  if (value?.mode !== 'template') return parseModelConfiguration(input);
  if (typeof value.template !== 'string')
    throw new Error('Expected a local AsyncAPI template directory.');
  const template = relativePath(value.template, 'template');
  if (
    template
      .split('/')
      .some((part) => part === 'node_modules' || part === '.git') ||
    /[?*{}[\]]/.test(template)
  ) {
    throw new Error('Choose a literal workspace template directory.');
  }
  const parameters = value.parameters ?? {};
  if (
    !parameters ||
    typeof parameters !== 'object' ||
    Array.isArray(parameters) ||
    Object.values(parameters).some((item) => typeof item !== 'string')
  ) {
    throw new Error(
      'AsyncAPI template parameters must be an object with string values.',
    );
  }
  return {
    ...parseOutput(value),
    mode: 'template',
    template,
    parameters,
    ...(value.modelProject !== undefined && {
      modelProject: projectName(value.modelProject, 'modelProject'),
    }),
  };
}

export function parseModelConfiguration(input: unknown): ModelConfiguration {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Expected an AsyncAPI codegen configuration object.');
  }
  const value = input as Partial<ModelConfiguration>;
  const { language } = value;
  if (value.mode !== 'models' || (language !== 'java' && language !== 'go')) {
    throw new Error(
      'AsyncAPI models require mode "models" and language "go" or "java".',
    );
  }
  const identifier = '[A-Za-z_][A-Za-z0-9_]*';
  const pattern = new RegExp(
    language === 'go'
      ? '^' + identifier + '$'
      : '^' + identifier + '(\\.' + identifier + ')*$',
  );
  const reserved =
    /^(?:_|package|import|class|interface|type|void|return|new|switch|default|var|const|func|struct|map|select|case|for|while|if|else|int|long|short|float|double|boolean|public|private|protected|static|final|extends|super|this|enum|assert|null|true|false|break|continue|try|catch|finally|throw|throws|yield|record)$/;
  if (
    typeof value.package !== 'string' ||
    !pattern.test(value.package) ||
    value.package.split('.').some((segment) => reserved.test(segment))
  ) {
    throw new Error('Choose a valid package name for ' + language + '.');
  }
  return {
    ...parseOutput(value),
    mode: 'models',
    language,
    package: value.package,
  };
}

function parseOutput(value: Partial<GeneratedOutput>): GeneratedOutput {
  const { generatedMode = 'committed', outputDirectory: output = 'generated' } =
    value;
  if (generatedMode !== 'committed' && generatedMode !== 'ephemeral') {
    throw new Error('generatedMode must be committed or ephemeral.');
  }
  const outputDirectory = relativePath(output, 'outputDirectory');
  if (
    /[[\]{}()*?!]/.test(outputDirectory) ||
    outputDirectory
      .split('/')
      .some((part) =>
        /^(?:\.|node_modules$|dist$|project\.json$|package\.json$|asyncapi\.codegen\.json$)/i.test(
          part,
        ),
      )
  ) {
    throw new Error(
      'Choose a literal, dedicated outputDirectory without reserved paths.',
    );
  }
  return {
    contract: projectName(value.contract, 'contract'),
    outputDirectory,
    generatedMode,
  };
}

export function projectOutput(
  root: string,
  config: Pick<GeneratedOutput, 'outputDirectory'>,
) {
  if (root === '.')
    throw new Error('Create the generated project below the workspace root.');
  const output = relativePath(
    posix.join(root, config.outputDirectory),
    'generated output',
  );
  if (
    output
      .split('/')
      .some((part) => /^(?:\.git|\.nx|node_modules)$/i.test(part))
  )
    throw new Error(
      `AsyncAPI generated output "${output}" contains a reserved directory.`,
    );
  // Nx 23.2 cannot reliably capture these literal output paths.
  if (output.startsWith('!') || /[()]/.test(output)) {
    throw new Error(
      `AsyncAPI generated output "${output}" cannot be cached safely. Choose an output path that does not start with "!" or contain parentheses.`,
    );
  }
  return output;
}

export function generatedOutputGlob(output: string): string {
  return output.replace(/[[\]{}*?]/g, '[$&]') + '/**/*';
}

export function generatedOutputPattern(output: string): string {
  const glob = generatedOutputGlob(output);
  if (glob === output + '/**/*') return '{workspaceRoot}/' + output;
  // Nx 23.2 needs a descendant pattern for an escaped directory. Anchor
  // escaped first segments so Nx accepts the output declaration.
  const anchor = glob.split('/')[0] === output.split('/')[0] ? '' : './';
  return '{workspaceRoot}/' + anchor + glob;
}

export function overlaps(first: string, second: string): boolean {
  const a = posix.normalize(first).toLowerCase();
  const b = posix.normalize(second).toLowerCase();
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}
