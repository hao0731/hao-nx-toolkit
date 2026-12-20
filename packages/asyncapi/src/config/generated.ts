import { posix } from 'node:path';
import { projectName, relativePath } from '../generators/paths';

export const codegenManifest = 'asyncapi.codegen.json';
export const generatedSchema = '@hao-nx-toolkit/asyncapi/codegen.schema.json';

export interface ModelConfiguration {
  contract: string;
  mode: 'models';
  language: 'go' | 'java';
  package: string;
  outputDirectory: string;
  generatedMode: 'committed' | 'ephemeral';
}

export function parseModelConfiguration(input: unknown): ModelConfiguration {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Expected an AsyncAPI codegen configuration object.');
  }
  const value = input as Partial<ModelConfiguration>;
  const { language, generatedMode = 'committed' } = value;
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
  if (generatedMode !== 'committed' && generatedMode !== 'ephemeral') {
    throw new Error('generatedMode must be committed or ephemeral.');
  }
  const outputDirectory = relativePath(
    value.outputDirectory ?? 'generated',
    'outputDirectory',
  );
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
    contract: projectName(value.contract ?? ''),
    mode: 'models',
    language,
    package: value.package,
    outputDirectory,
    generatedMode,
  };
}

export function projectOutput(
  root: string,
  config: Pick<ModelConfiguration, 'outputDirectory'>,
) {
  if (root === '.')
    throw new Error('Create the generated project below the workspace root.');
  return posix.join(root, config.outputDirectory);
}
