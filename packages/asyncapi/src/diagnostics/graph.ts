import type { CreateNodesV2, ProjectGraph } from '@nx/devkit';

export const protocol = 'asyncapi';
const plugin = '@hao-nx-toolkit/' + protocol;

export interface ContractDiagnostic {
  plugin: string;
  project?: string;
  file: string;
  code: string;
  message: string;
}

export function graphErrorPolicy(value: unknown): 'throw' | 'report' {
  if (value === undefined || value === 'throw') return 'throw';
  if (value === 'report') return value;
  throw new Error(`${plugin} onGraphError must be "throw" or "report".`);
}

export function diagnostic(
  cause: unknown,
  file: string,
  code: string,
  project?: string,
): ContractDiagnostic {
  // Validators use ordinary Error for user inputs. Preserve programming errors
  // (such as TypeError and ReferenceError) and unrelated filesystem failures.
  if (cause instanceof SyntaxError || cause instanceof URIError) {
    return {
      plugin,
      file,
      code,
      message: 'Fix the syntax of the AsyncAPI input. ' + cause.message,
      ...(project && { project }),
    };
  }
  if (!(cause instanceof Error) || cause.constructor !== Error) throw cause;
  const errno = (cause as NodeJS.ErrnoException).code;
  if (errno && !['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP'].includes(errno))
    throw cause;
  return {
    plugin,
    file,
    code,
    message: cause.message,
    ...(project && { project }),
  };
}

// Nx invokes these hooks in sequence on the same loaded plugin, including
// when isolated. The registration options preserve scope even when separate
// registrations use equal options with different include and exclude patterns.
const registrations = new WeakMap<object, Map<string, RegistrationState>>();

export interface AsyncApiBundleClaim {
  target: string;
  output: string;
}

export interface AsyncApiInputDiscovery {
  source: string;
  files: string[];
  referencesComplete: boolean;
  rulesComplete: boolean;
  safetyFiles: string[];
  bundleClaims?: AsyncApiBundleClaim[];
}

type RegistrationState = {
  discovery?: {
    contracts: Set<string>;
    generated: Set<string>;
    governance: Set<string>;
  };
  reports?: Map<string, ContractDiagnostic[]>;
};

function registrationState(workspace: string, options: object) {
  let workspaces = registrations.get(options);
  if (!workspaces) registrations.set(options, (workspaces = new Map()));
  let state = workspaces.get(workspace);
  if (!state) workspaces.set(workspace, (state = {}));
  return state;
}

export function startDiscovery(workspace: string, options: object) {
  const discovery = {
    contracts: new Set<string>(),
    generated: new Set<string>(),
    governance: new Set<string>(),
  };
  registrationState(workspace, options).discovery = discovery;
  return discovery;
}

export function discoveredProjects(workspace: string, options: unknown) {
  return options && typeof options === 'object'
    ? registrations.get(options)?.get(workspace)?.discovery
    : undefined;
}

export function startDependencyDiagnostics(
  workspace: string,
  options: unknown,
) {
  const reports = new Map<string, ContractDiagnostic[]>();
  if (options && typeof options === 'object')
    registrationState(workspace, options).reports = reports;
  return (project: string, file: string, code: string, cause: unknown) => {
    const entries = reports.get(project) ?? [];
    entries.push(diagnostic(cause, file, code, project));
    reports.set(project, entries);
  };
}

export function createMetadata(
  _graph: ProjectGraph,
  options: unknown,
  context: Parameters<CreateNodesV2[1]>[2],
) {
  const state =
    options && typeof options === 'object'
      ? registrations.get(options)?.get(context.workspaceRoot)
      : undefined;
  const reports = state?.reports;
  if (state) delete state.reports;
  return Object.fromEntries(
    [...(reports ?? [])].map(([project, entries]) => [
      project,
      { metadata: { contractDiagnostics: { [protocol]: entries } } },
    ]),
  );
}
