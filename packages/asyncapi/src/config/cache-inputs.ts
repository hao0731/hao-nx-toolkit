import type { TargetConfiguration } from '@nx/devkit';
import { isDeepStrictEqual } from 'node:util';
import { asyncapiPlugin } from './plugin';

type Inputs = NonNullable<TargetConfiguration['inputs']>;
type Input = Inputs[number];

/** Include actual installed identities so a removed or replaced tool cannot reuse a cached result. */
function installedToolsInput(tools: readonly string[]): { runtime: string } {
  const names = tools.map((tool) => "'" + tool + "'").join(',');
  const script = [
    `[${names}].map(name => {`,
    'try {',
    "const fs = require('node:fs');",
    "const root = 'node_modules/' + name + '/';",
    "const manifest = fs.readFileSync(root + 'package.json');",
    'const pkg = JSON.parse(manifest);',
    "const binary = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.spectral;",
    'const entry = binary || pkg.main;',
    "const hash = require('node:crypto').createHash('sha256').update(manifest);",
    'if (entry) hash.update(fs.readFileSync(root + entry));',
    "return hash.digest('hex');",
    "} catch { return 'unavailable'; }",
    "}).join(',')",
  ].join(' ');
  return { runtime: `node --no-warnings -p "${script}"` };
}

export function contractInputs(
  files: Iterable<string>,
  tools: readonly string[],
): Inputs {
  return [
    '{projectRoot}/**/*',
    ...Array.from(
      files,
      (file) => `{workspaceRoot}/${file.replace(/[[\]{}()*?]/g, '[$&]')}`,
    ),
    ...[
      'nx.json',
      'package.json',
      'pnpm-lock.yaml',
      'package-lock.json',
      'npm-shrinkwrap.json',
      'yarn.lock',
      'bun.lock',
      'bun.lockb',
    ].map((file) => `{workspaceRoot}/${file}`),
    {
      runtime:
        'node --no-warnings -p "process.version + process.platform + process.arch"',
    },
    ...['NODE_OPTIONS', 'NODE_PATH', 'TZ', 'LANG', 'LC_ALL'].map((env) => ({
      env,
    })),
    installedToolsInput(tools),
    { externalDependencies: [asyncapiPlugin, ...tools] },
  ];
}

function additiveInput(input: Input) {
  if (typeof input === 'string') {
    return (
      input.startsWith('{projectRoot}/') || input.startsWith('{workspaceRoot}/')
    );
  }
  const keys = Object.keys(input);
  return (
    keys.length === 1 && keys.some((key) => key === 'env' || key === 'runtime')
  );
}

function invalidInputs(label: string): never {
  throw new Error(
    label +
      ' must retain the inferred AsyncAPI inputs. Remove the inputs override or use the Nx spread ("...") with additional positive workspace or project paths, environment variables, or runtime commands.',
  );
}

export function assertInputExtension(
  label: string,
  authored: Inputs | undefined,
) {
  if (
    authored &&
    (authored.filter((input) => input === '...').length !== 1 ||
      authored.some((input) => input !== '...' && !additiveInput(input)))
  )
    invalidInputs(label);
}

export function assertEffectiveInputs(
  label: string,
  actual: Inputs | undefined,
  required: Inputs,
) {
  if (
    !actual ||
    required.some(
      (input) => !actual.some((entry) => isDeepStrictEqual(input, entry)),
    ) ||
    actual.some(
      (input) =>
        !required.some((entry) => isDeepStrictEqual(input, entry)) &&
        !additiveInput(input),
    )
  )
    invalidInputs(label);
}
