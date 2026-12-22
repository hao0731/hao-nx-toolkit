import type { ProjectConfiguration } from '@nx/devkit';
import { posix } from 'node:path';
import { overlaps } from './generated';

export function assertBundleIsolation(
  label: string,
  output: string,
  outputs: Iterable<readonly [string, string]>,
  sources: Iterable<string>,
  roots: Iterable<string>,
) {
  const conflict =
    [...outputs].find(
      ([other, path]) =>
        (other !== label || path !== output) && overlaps(output, path),
    )?.[0] ??
    [...sources].find((path) => overlaps(output, path)) ??
    [...roots].find((root) => root !== '.' && overlaps(output, root));
  if (conflict)
    throw new Error(
      `${label} bundle output "${output}" overlaps "${conflict}". Set a separate bundleDirectory in nx.json.`,
    );
}

export function foreignContractOutputs(
  projects: Iterable<readonly [string, ProjectConfiguration]>,
): Array<readonly [string, string]> {
  const outputs: Array<readonly [string, string]> = [];
  for (const [name, project] of projects) {
    for (const [target, settings] of Object.entries(project.targets ?? {})) {
      if (
        !/^@hao-nx-toolkit\/(?:openapi(?:-go)?|protobuf):(?:bundle|codegen)$/.test(
          settings.executor ?? '',
        )
      ) {
        continue;
      }
      for (const declaration of settings.outputs ?? []) {
        // OpenAPI Go appends this glob to an escaped literal output directory
        // so Nx 23.2 restores its descendants.
        const literal =
          settings.executor === '@hao-nx-toolkit/openapi-go:codegen'
            ? declaration.replace(/\/\*\*\/\*$/, '')
            : declaration;
        const path = literal
          .replace(/^\{(?:workspaceRoot|projectRoot)\}\/(?:\.\/)?/, '')
          .replace(/^\{!\}/, '!')
          .replace(/\[([[\]{}()*?])\]/g, '$1');
        outputs.push([
          name + ':' + target,
          literal.startsWith('{projectRoot}/')
            ? posix.join(project.root, path)
            : path,
        ]);
      }
    }
  }
  return outputs;
}
