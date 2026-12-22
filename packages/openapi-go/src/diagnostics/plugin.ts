import type {
  CreateDependencies,
  CreateNodesResultArray,
  CreateNodesV2,
} from '@nx/devkit';
import { existsSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parseOpenApiGoPluginOptions } from '../config/plugin';
import { createNodesV2 as inferNodes } from '../graph/create-nodes';
import { createDependencies as inferDependencies } from '../graph/create-dependencies';
import { getCoreDevkit, getGeneratedProjectConfig } from '../graph/load';
import { manifestReport, startDependencyDiagnostics } from './graph';

export const createNodesV2: CreateNodesV2 = [
  inferNodes[0],
  async (files, options, context) => {
    if (!files.length) return [];
    // Keep default inference and errors unchanged.
    const policy = parseOpenApiGoPluginOptions(options).onGraphError;
    if (policy !== 'report') return inferNodes[1](files, options, context);
    // Registration and module loading errors are workspace setup failures.
    getCoreDevkit().readOpenApiPluginOptions(context.nxJsonConfiguration);
    await getGeneratedProjectConfig();
    const results: CreateNodesResultArray = [];
    for (const file of new Set(files)) {
      try {
        results.push(...(await inferNodes[1]([file], options, context)));
      } catch (cause) {
        const root = posix.dirname(file);
        const hasProject = ['project.json', 'package.json'].some((name) =>
          existsSync(join(context.workspaceRoot, root, name)),
        );
        results.push(manifestReport(root, file, cause, !hasProject));
      }
    }
    return results;
  },
];

export const createDependencies: CreateDependencies = (options, context) => {
  if (parseOpenApiGoPluginOptions(options).onGraphError !== 'report')
    return inferDependencies(options, context);
  const report = startDependencyDiagnostics(context.workspaceRoot, options);
  const reportContext = {
    ...context,
    onOpenApiGoError(project: string, marker: string, cause: unknown) {
      // Discovery already identified this manifest. Keep one diagnostic
      // even when a managed project supplies an authored codegen target.
      if (
        !context.projects[project]?.metadata?.contractDiagnostics?.[
          'openapi-go'
        ]?.length
      )
        report(project, marker, 'OPENAPI_GO_GRAPH_DEPENDENCY', cause);
    },
  };
  return inferDependencies(options, reportContext);
};
