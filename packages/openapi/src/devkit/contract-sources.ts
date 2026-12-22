import type { ProjectGraph } from '@nx/devkit';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import {
  checkSourceOwner,
  checkTrackedSourcePath,
  visitContractDocuments,
  type OpenApiDocumentReference,
} from '../config/contract-sources';
import type { OpenApiContractDescriptor } from './contract';

/** Validate and list current contract documents after Nx has established file ownership. */
export function readOpenApiContractSources(
  workspaceRoot: string,
  graph: ProjectGraph,
  contract: OpenApiContractDescriptor,
): {
  files: string[];
  references: OpenApiDocumentReference[];
} {
  const declared = graph.nodes[contract.name].data.implicitDependencies ?? [];
  const allowed = new Set([
    contract.name,
    ...declared.filter((name) => !declared.includes(`!${name}`)),
  ]);
  const rootLength = (root: string) => (root === '.' ? 0 : root.length);
  const projects = Object.values(graph.nodes).sort(
    (left, right) => rootLength(right.data.root) - rootLength(left.data.root),
  );
  const canonicalWorkspace = realpathSync(workspaceRoot);
  const files: string[] = [];
  const references: OpenApiDocumentReference[] = [];
  visitContractDocuments(
    contract.entry,
    (file, source) => {
      const path = join(workspaceRoot, file);
      if (!lstatSync(path, { throwIfNoEntry: false })) {
        throw new Error(
          `${source}: OpenAPI file "${file}" does not exist. Correct the reference or restore the file.`,
        );
      }
      checkTrackedSourcePath(file, source, path, canonicalWorkspace);
      const owner = projects.find(({ data: { root } }) => {
        const relative = posix.relative(root, file);
        return relative !== '..' && !relative.startsWith('../');
      });
      checkSourceOwner(file, source, owner?.name, contract.name, allowed);
      files.push(file);
      return path;
    },
    (_file, path) => readFileSync(path, 'utf8'),
    (reference) => references.push(reference),
  );
  return { files, references };
}
