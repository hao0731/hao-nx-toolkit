import type {
  CreateNodesV2,
  ProjectConfiguration,
  ProjectGraph,
} from '@nx/devkit';

export const protocol = 'openapi';
export const bundleOutputDiagnostic = 'OPENAPI_GRAPH_BUNDLE_OUTPUT';
export const targetDiagnostic = 'OPENAPI_GRAPH_TARGET';
const plugin = '@hao-nx-toolkit/' + protocol;

export function participatesInBundleInputScan(
  project: ProjectConfiguration,
): boolean {
  return (
    !!project.metadata?.openapi &&
    (typeof project.metadata.openapiContractSource === 'string' ||
      Object.values(project.targets ?? {}).some(
        ({ executor }) =>
          executor === '@hao-nx-toolkit/openapi:lint' ||
          executor === '@hao-nx-toolkit/openapi:bundle',
      ))
  );
}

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
// when isolated. Every dependency pass replaces the previous diagnostics.
const pending = new Map<string, ProjectsDiagnostics>();
type ProjectsDiagnostics = Map<string, ContractDiagnostic[]>;

export function startDependencyDiagnostics(
  workspace: string,
  options: unknown,
) {
  const reports: ProjectsDiagnostics = new Map();
  pending.set(JSON.stringify([workspace, options]), reports);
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
  const key = JSON.stringify([context.workspaceRoot, options]);
  const reports = pending.get(key);
  pending.delete(key);
  return Object.fromEntries(
    [...(reports ?? [])].map(([project, entries]) => [
      project,
      { metadata: { contractDiagnostics: { [protocol]: entries } } },
    ]),
  );
}
