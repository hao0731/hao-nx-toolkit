import type { CustomHasher, ProjectGraph, PromiseExecutor } from '@nx/devkit';
import { formatDiagnostic, readDiagnostics } from './read';
import codegen from '../executors/codegen/codegen';
import checkGenerated from '../executors/check-generated/check-generated';
import originalHashCodegen from '../executors/codegen/hasher';

function requireSafeInputs(
  graph: ProjectGraph,
  project: string,
  target: string,
) {
  const definition = graph.nodes[project]?.data.targets?.[target];
  const projects = new Set([project]);
  for (const dependency of definition?.dependsOn ?? []) {
    if (typeof dependency === 'string') continue;
    if (typeof dependency.projects === 'string')
      projects.add(dependency.projects);
    else for (const linked of dependency.projects ?? []) projects.add(linked);
  }
  const reports = [...projects].flatMap((name) => readDiagnostics(graph, name));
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

function guardHash(hasher?: CustomHasher): CustomHasher {
  return (task, context) => {
    requireSafeInputs(
      context.projectGraph,
      task.target.project,
      task.target.target,
    );
    if (hasher) return hasher(task, context);
    const { env } = context as typeof context & { env?: NodeJS.ProcessEnv };
    return context.hasher.hashTask(task, context.taskGraph, env ?? process.env);
  };
}

export const safeCodegen: typeof codegen = guard(codegen);
export const safeCheckGenerated: typeof checkGenerated = guard(checkGenerated);
export const hashCodegen = guardHash(originalHashCodegen);
export const hash = guardHash();

export default hashCodegen;
