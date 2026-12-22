import type { CustomHasher, ProjectGraph, PromiseExecutor } from '@nx/devkit';
import bundle from '../executors/bundle/bundle';
import lint from '../executors/lint/lint';
import breaking from '../executors/breaking/breaking';
import { bundleOutputDiagnostic } from './graph';
import { formatDiagnostic, readDiagnostics } from './read';

function requireSafeInputs(
  graph: ProjectGraph,
  project: string,
  target: string,
) {
  const executor = graph.nodes[project]?.data.targets?.[target]?.executor;
  const isBundle = executor === '@hao-nx-toolkit/openapi:bundle';
  const reports = readDiagnostics(graph, project).filter(
    ({ code }) => isBundle || code !== bundleOutputDiagnostic,
  );
  if (isBundle) {
    // The bundle executor checks output isolation against every managed
    // OpenAPI project's inputs. Cache restoration has the same prerequisite.
    for (const [peer, { data }] of Object.entries(graph.nodes)) {
      if (peer === project || !data.metadata?.openapi) continue;
      const participates = Object.values(data.targets ?? {}).some(
        ({ executor }) =>
          executor === '@hao-nx-toolkit/openapi:lint' ||
          executor === '@hao-nx-toolkit/openapi:bundle',
      );
      if (participates)
        reports.push(
          ...readDiagnostics(graph, peer).filter(
            ({ plugin, code }) =>
              plugin === '@hao-nx-toolkit/openapi' &&
              code !== bundleOutputDiagnostic,
          ),
        );
    }
  }
  if (reports.length) throw new Error(reports.map(formatDiagnostic).join('\n'));
}

function guard<T>(executor: PromiseExecutor<T>): PromiseExecutor<T> {
  return (options, context) => {
    if (context.projectName && context.projectGraph && context.targetName)
      requireSafeInputs(
        context.projectGraph,
        context.projectName,
        context.targetName,
      );
    return executor(options, context);
  };
}

export const safeBundle: typeof bundle = guard(bundle);
export const safeLint: typeof lint = guard(lint);
export const safeBreaking: typeof breaking = guard(breaking);

// Nx can restore outputs without running an executor. Check diagnostics before
// that decision, then keep the usual input hash for healthy projects.
export const hash: CustomHasher = (task, context) => {
  requireSafeInputs(
    context.projectGraph,
    task.target.project,
    task.target.target,
  );
  const { env } = context as typeof context & { env?: NodeJS.ProcessEnv };
  return context.hasher.hashTask(task, context.taskGraph, env ?? process.env);
};
