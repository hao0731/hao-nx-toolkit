import type {
  NxJsonConfiguration,
  ProjectConfiguration,
  TargetConfiguration,
} from '@nx/devkit';
import { minimatch } from 'minimatch';
import { assertInputExtension } from './cache-inputs';
import { asyncapiPlugin, type ResolvedAsyncApiPluginOptions } from './plugin';
import {
  assertContractTargetShape,
  assertGovernanceTarget,
  contractTargets,
} from './contract-targets';
import { resolveAsyncApiBundle } from '../devkit/contract';
import {
  assertDriftTarget,
  checkGeneratedTarget,
  driftTarget,
} from '../graph/generated';

type ProjectIdentity = Pick<ProjectConfiguration, 'name' | 'root' | 'tags'>;

function isGlobSelector(pattern: string) {
  // Keep the selector markers aligned with Nx's name, tag, and target key classification.
  return /[[|*{}()]/.test(pattern);
}

function matchesProjectGlob(pattern: string, candidates: string[]) {
  // Nx project selectors include dot-prefixed segments, unlike target key globs.
  const matcher = minimatch.makeRe(pattern, { dot: true });
  if (!matcher) throw new Error('Invalid glob pattern ' + pattern);
  return candidates.some(
    (candidate) => candidate === pattern || matcher.test(candidate),
  );
}

function matchesProjectName(name: string, pattern: string) {
  if (name === pattern) return true;
  if (isGlobSelector(pattern)) return matchesProjectGlob(pattern, [name]);
  // A name token also matches before an underscore, but not before a hyphen.
  return new RegExp(`(?<![@a-zA-Z0-9-])${pattern}(?![@a-zA-Z0-9-])`, 'i').test(
    name,
  );
}

function matchesProject(
  { name = '', root, tags = [] }: ProjectIdentity,
  selectors: string[],
) {
  let included = selectors[0]?.startsWith('!') ?? false;
  for (const selector of selectors) {
    if (!selector || selector.startsWith('nx-cloud:')) continue;
    const excluded = selector.startsWith('!');
    const pattern = excluded ? selector.slice(1) : selector;
    if (pattern === name) {
      included = !excluded;
      continue;
    }

    const separator = pattern.indexOf(':');
    const kind = separator === -1 ? '' : pattern.slice(0, separator);
    const value = pattern.slice(separator + 1);
    let matches = true;
    if (value !== '*') {
      switch (kind) {
        case 'tag':
          matches =
            tags.includes(value) ||
            (isGlobSelector(value) && matchesProjectGlob(value, tags));
          break;
        case 'name':
          matches = matchesProjectName(name, value);
          break;
        case 'directory':
          matches = matchesProjectGlob(value, [root]);
          break;
        default:
          matches =
            matchesProjectName(name, value) ||
            matchesProjectGlob(value, [root]);
      }
    }
    if (matches) included = !excluded;
  }
  return included;
}

function asyncApiTargetDefaults(
  nx: NxJsonConfiguration,
  project: ProjectIdentity,
  target: string,
  kind: string,
): Partial<TargetConfiguration>[] {
  const defaults = nx.targetDefaults ?? {};
  const executor = asyncapiPlugin + ':' + kind;
  const keys = [
    executor,
    target,
    ...Object.keys(defaults)
      .filter(
        (key) =>
          key !== executor &&
          key !== target &&
          isGlobSelector(key) &&
          minimatch(target, key),
      )
      .sort((a, b) => b.length - a.length),
  ];
  for (const key of keys) {
    if (!Object.hasOwn(defaults, key)) continue;
    const value = defaults[key];
    const entries = Array.isArray(value)
      ? value.filter(({ filter }) => {
          if (filter?.executor && filter.executor !== executor) return false;
          if (filter?.plugin && filter.plugin !== asyncapiPlugin) return false;
          return !filter?.projects || matchesProject(project, filter.projects);
        })
      : [value];
    if (entries.length) return entries;
  }
  return [];
}

function assertAsyncApiTargetDefaults(
  nx: NxJsonConfiguration,
  project: ProjectIdentity,
  target: string,
  kind: string,
) {
  const entries = asyncApiTargetDefaults(nx, project, target, kind);
  const label = 'nx.json targetDefaults for ' + project.name + ':' + target;
  if (kind === 'breaking' || kind === 'check-generated') {
    const effective = Object.assign({}, ...entries) as TargetConfiguration;
    if (effective.cache === true || effective.continuous) {
      throw new Error(
        label +
          ' must keep the AsyncAPI check uncached and run it to completion.',
      );
    }
    if (
      kind === 'check-generated' &&
      (effective.outputs?.some((entry) => entry !== '...') ||
        (effective.dependsOn !== undefined &&
          (effective.dependsOn.length !== 1 ||
            effective.dependsOn[0] !== '...')))
    ) {
      throw new Error(
        label +
          ' must preserve the AsyncAPI bundle dependency and declare no drift outputs.',
      );
    }
    return;
  }

  // Each matching entry layers over the previous entry and then the inferred
  // target. An inputs replacement discards that base. Later spreads cannot
  // recover the base unless a later entry itself replaces the input array.
  let inputs: TargetConfiguration['inputs'];
  for (const entry of entries) {
    if (!entry.inputs) continue;
    const previous = inputs;
    inputs = previous
      ? entry.inputs.flatMap((input) => (input === '...' ? previous : [input]))
      : entry.inputs;
  }
  assertInputExtension(label, inputs);
}

function overlayArray<T>(before: T[] | undefined, after: T[] | undefined) {
  return (
    after?.flatMap((entry) => (entry === '...' ? (before ?? []) : [entry])) ??
    before
  );
}

function overlayTarget(
  before: TargetConfiguration,
  after: Partial<TargetConfiguration>,
): TargetConfiguration {
  return {
    ...before,
    ...after,
    inputs: overlayArray(before.inputs, after.inputs),
    dependsOn: overlayArray(before.dependsOn, after.dependsOn),
    outputs: overlayArray(before.outputs, after.outputs),
    options: { ...before.options, ...after.options },
  };
}

export function preflightContractDefaults(
  nx: NxJsonConfiguration,
  project: ProjectIdentity & { name: string },
  options: ResolvedAsyncApiPluginOptions,
  authored: (ProjectConfiguration['targets'] | undefined)[] = [],
) {
  const { output } = resolveAsyncApiBundle(project.name, options);
  const targets: Record<string, TargetConfiguration> = {};
  for (const [name, kind, , dependsOn] of contractTargets(options)) {
    const entries = asyncApiTargetDefaults(nx, project, name, kind);
    assertAsyncApiTargetDefaults(nx, project, name, kind);
    const executor = asyncapiPlugin + ':' + kind;
    const inferred = {
      executor,
      cache: kind !== 'breaking',
      dependsOn: [...dependsOn],
      outputs: kind === 'bundle' ? ['{workspaceRoot}/' + output] : [],
      ...(kind === 'bundle' ? { options: { output } } : {}),
    };
    // Nx ignores defaults that would replace the executor and layers compatible
    // defaults between inferred targets and explicitly authored target fields.
    targets[name] = entries
      .filter(
        (entry) =>
          !entry.command && (!entry.executor || entry.executor === executor),
      )
      .concat(authored.flatMap((layer) => (layer?.[name] ? [layer[name]] : [])))
      .reduce<TargetConfiguration>(overlayTarget, inferred);
  }
  assertContractTargetShape(
    project.name,
    { ...project, targets },
    options,
    output,
  );
}

export function preflightGeneratedDefaults(
  nx: NxJsonConfiguration,
  project: ProjectIdentity & { name: string },
  options: ResolvedAsyncApiPluginOptions,
  codegen: TargetConfiguration,
  committed: boolean,
) {
  const { codegenTargetName, checkGeneratedTargetName } = options;
  const effective = (
    name: string,
    kind: string,
    inferred: TargetConfiguration,
  ) =>
    asyncApiTargetDefaults(nx, project, name, kind)
      .filter(
        (entry) =>
          !entry.command &&
          (!entry.executor || entry.executor === inferred.executor),
      )
      .reduce<TargetConfiguration>(overlayTarget, inferred);
  const prospective = {
    ...project,
    targets: {
      [codegenTargetName]: effective(codegenTargetName, 'codegen', codegen),
      ...(committed && {
        [checkGeneratedTargetName]: effective(
          checkGeneratedTargetName,
          'check-generated',
          driftTarget(codegen),
        ),
      }),
    },
  };
  checkGeneratedTarget(project.name, prospective, codegenTargetName, codegen);
  if (committed)
    assertDriftTarget(
      project.name,
      prospective,
      checkGeneratedTargetName,
      codegen,
    );
}

export function preflightGovernanceDefaults(
  nx: NxJsonConfiguration,
  project: ProjectIdentity & { name: string },
  target: string,
) {
  const executor = asyncapiPlugin + ':check-deletions';
  const configuration = asyncApiTargetDefaults(
    nx,
    project,
    target,
    'check-deletions',
  )
    .filter(
      (entry) =>
        !entry.command && (!entry.executor || entry.executor === executor),
    )
    .reduce<TargetConfiguration>(overlayTarget, { executor, cache: false });
  assertGovernanceTarget(project.name, target, configuration);
}
