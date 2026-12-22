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
