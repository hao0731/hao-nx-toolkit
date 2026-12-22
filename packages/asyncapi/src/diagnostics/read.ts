import type { ProjectGraph } from '@nx/devkit';
import type { ContractDiagnostic } from './graph';

const protocols = ['openapi', 'openapi-go', 'asyncapi', 'protobuf'];

export function readDiagnostics(
  graph: ProjectGraph,
  project?: string,
): ContractDiagnostic[] {
  const projects =
    project === undefined ? Object.keys(graph.nodes).sort() : [project];
  const results = new Map<string, ContractDiagnostic>();
  for (const name of projects) {
    const metadata = graph.nodes[name]?.data.metadata?.contractDiagnostics;
    for (const protocol of protocols) {
      const entries: unknown = metadata?.[protocol];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (
          entry?.plugin === '@hao-nx-toolkit/' + protocol &&
          typeof entry.file === 'string' &&
          typeof entry.code === 'string' &&
          typeof entry.message === 'string'
        ) {
          results.set(JSON.stringify(entry), entry);
        }
      }
    }
  }
  return [...results.values()];
}

export function formatDiagnostic(entry: ContractDiagnostic) {
  const project = entry.project ? ` (${entry.project})` : '';
  return `[${entry.plugin} ${entry.code}] ${entry.file}${project}: ${entry.message}`;
}
