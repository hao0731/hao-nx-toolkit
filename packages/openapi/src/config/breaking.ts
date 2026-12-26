import { normalizeRelativePath } from './paths';
import { readChoice, readObject, readString, validateKeys } from './values';

export interface BreakingOptions {
  against?: string;
  baselineFile?: string;
  baselineEntry?: string;
  severityLevels?: string;
  policy?: { mode?: 'enforce' | 'warn' };
  failOn?: 'error' | 'warning';
  format?: 'text' | 'json';
  onMissingBaseline?: 'fail' | 'skip-new';
  reportFile?: string;
  oasdiffBinary?: string;
  renames?: Record<string, string>;
}

type BreakingSource =
  | { against: string; baselineFile?: never }
  | { baselineFile: string; against?: never };

type BreakingSettings = Omit<
  BreakingOptions,
  'against' | 'baselineFile' | 'policy' | 'severityLevels'
> & {
  severityLevels?: { file: string; relativeTo: 'project' | 'workspace' };
  policy: Required<NonNullable<BreakingOptions['policy']>>;
} & Required<
    Pick<BreakingOptions, 'failOn' | 'format' | 'onMissingBaseline' | 'renames'>
  >;

export type ResolvedBreakingOptions = BreakingSettings & BreakingSource;

const keys = [
  'against',
  'baselineFile',
  'baselineEntry',
  'severityLevels',
  'policy',
  'failOn',
  'format',
  'onMissingBaseline',
  'reportFile',
  'oasdiffBinary',
  'renames',
] as const satisfies readonly (keyof BreakingOptions)[];

export function parseBreakingOptions(
  value: unknown = {},
  label = 'breaking',
): BreakingOptions {
  const options = readObject(value, label);
  validateKeys(options, keys, label);
  const result: BreakingOptions = {};

  for (const key of ['against', 'oasdiffBinary'] as const) {
    if (options[key] !== undefined) {
      result[key] = readString(options[key], `${label}.${key}`);
    }
  }
  for (const key of [
    'baselineFile',
    'baselineEntry',
    'reportFile',
    'severityLevels',
  ] as const) {
    if (options[key] !== undefined) {
      result[key] = normalizeRelativePath(options[key], `${label}.${key}`);
    }
  }
  if (result.against && result.baselineFile) {
    throw new Error(
      `${label} has both against and baselineFile. Choose one baseline source.`,
    );
  }
  if (options.policy !== undefined) {
    const policy = readObject(options.policy, `${label}.policy`);
    validateKeys(policy, ['mode'], `${label}.policy`);
    result.policy =
      policy.mode === undefined
        ? {}
        : {
            mode: readChoice(
              policy.mode,
              ['enforce', 'warn'],
              `${label}.policy.mode`,
            ),
          };
  }
  if (options.failOn !== undefined) {
    result.failOn = readChoice(
      options.failOn,
      ['error', 'warning'],
      `${label}.failOn`,
    );
  }
  if (options.format !== undefined) {
    result.format = readChoice(
      options.format,
      ['text', 'json'],
      `${label}.format`,
    );
  }
  if (options.onMissingBaseline !== undefined) {
    result.onMissingBaseline = readChoice(
      options.onMissingBaseline,
      ['fail', 'skip-new'],
      `${label}.onMissingBaseline`,
    );
  }
  if (options.renames !== undefined) {
    result.renames = Object.fromEntries(
      Object.entries(readObject(options.renames, `${label}.renames`)).map(
        ([oldName, newName]) => [
          readString(oldName, `${label}.renames key`),
          readString(newName, `${label}.renames[${JSON.stringify(oldName)}]`),
        ],
      ),
    );
    const entries = Object.entries(result.renames);
    if (
      entries.some(([oldName, newName]) => oldName === newName) ||
      new Set(entries.map(([, newName]) => newName)).size !== entries.length
    ) {
      throw new Error(
        `${label}.renames requires a one-to-one mapping from old project names to different new names.`,
      );
    }
  }
  return result;
}

export function resolveBreakingOptions(
  cli?: unknown,
  project?: unknown,
  workspace?: unknown,
): ResolvedBreakingOptions {
  const levels = [
    [
      'workspace',
      parseBreakingOptions(workspace, 'workspace breaking options'),
    ],
    ['project', parseBreakingOptions(project, 'project breaking options')],
    ['workspace', parseBreakingOptions(cli, 'CLI breaking options')],
  ] as const;

  let source: BreakingSource = { against: 'origin/main' };
  const settings: BreakingSettings = {
    policy: { mode: 'enforce' },
    failOn: 'error',
    format: 'text',
    onMissingBaseline: 'fail',
    renames: {},
  };
  for (const [
    relativeTo,
    { against, baselineFile, policy, severityLevels, ...overrides },
  ] of levels) {
    if (baselineFile) source = { baselineFile };
    if (against) source = { against };
    if (severityLevels)
      settings.severityLevels = { file: severityLevels, relativeTo };
    if (policy?.mode !== undefined) settings.policy.mode = policy.mode;
    Object.assign(settings, overrides);
  }
  return { ...settings, ...source };
}
