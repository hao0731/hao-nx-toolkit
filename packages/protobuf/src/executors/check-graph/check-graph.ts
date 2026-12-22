import {
  createProjectGraphAsync,
  logger,
  type CustomHasher,
  type PromiseExecutor,
} from '@nx/devkit';
import { formatDiagnostic, readDiagnostics } from '../../diagnostics/read';

function requireUncached(cache: boolean | undefined) {
  if (cache === true)
    throw new Error(
      'The check-graph target must remain uncached. Set cache: false on the target.',
    );
}

export const hashCheckGraph: CustomHasher = (task, context) => {
  const target =
    context.projectGraph.nodes[task.target.project].data.targets?.[
      task.target.target
    ];
  requireUncached(task.cache ?? target?.cache);
  const { env } = context as typeof context & { env?: NodeJS.ProcessEnv };
  return context.hasher.hashTask(task, context.taskGraph, env ?? process.env);
};

const checkGraph: PromiseExecutor<Record<string, never>> = async (
  _,
  context,
) => {
  requireUncached(context.target?.cache);
  const graph = context.projectGraph ?? (await createProjectGraphAsync());
  const reports = readDiagnostics(graph);
  for (const report of reports) logger.error(formatDiagnostic(report));
  return { success: reports.length === 0 };
};

export default checkGraph;
