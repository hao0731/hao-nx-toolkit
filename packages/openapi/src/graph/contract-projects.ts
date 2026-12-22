import type { ProjectConfiguration } from '@nx/devkit';
import { minimatch } from 'minimatch';
import { posix } from 'node:path';
import {
  parseOpenApiContractMetadata,
  type ResolvedOpenApiPluginOptions,
} from '../config';

export const contractFilesGlob =
  '**/{project.json,package.json,openapi.yaml,openapi.yml,openapi.json}';

const excludedDiscoveryDirectories = new Set([
  'dist',
  'generated',
  'fixtures',
  '__fixtures__',
]);

interface ProjectFiles {
  readonly root: string;
  projectFile?: string;
  packageFile?: string;
  readonly entries: string[];
}

interface PackageConfiguration {
  name?: string;
  scripts?: Record<string, string>;
  nx?: Partial<ProjectConfiguration> & { includedScripts?: string[] };
}

function includesConvention(
  file: string,
  options: ResolvedOpenApiPluginOptions,
): boolean {
  const root = posix.dirname(file);
  return (
    !file.startsWith(options.bundleDirectory + '/') &&
    !root
      .split('/')
      .some((part) => excludedDiscoveryDirectories.has(part.toLowerCase())) &&
    options.include.some((pattern) =>
      minimatch(file, pattern, { dot: true, nonegate: true }),
    )
  );
}

export function readOpenApiProjects(
  files: readonly string[],
  options: ResolvedOpenApiPluginOptions,
  readConfig: <T extends object>(file: string) => T,
  onError?: (
    root: string,
    source: string,
    name: string,
    cause: unknown,
    needsName: boolean,
  ) => void,
) {
  const roots = new Map<string, ProjectFiles>();
  for (const file of new Set(files)) {
    const root = posix.dirname(file);
    const group = roots.get(root) ?? { root, entries: [] };
    roots.set(root, group);
    if (posix.basename(file) === 'project.json') group.projectFile = file;
    else if (posix.basename(file) === 'package.json') group.packageFile = file;
    else if (includesConvention(file, options)) group.entries.push(file);
  }

  const names = new Map<string, string>();
  return Array.from(roots.values()).flatMap(
    ({ root, projectFile, packageFile, entries }) => {
      const project = projectFile
        ? readConfig<Partial<ProjectConfiguration>>(projectFile)
        : {};
      const manifest = packageFile
        ? readConfig<PackageConfiguration>(packageFile)
        : {};
      const metadata =
        projectFile && project.metadata?.openapi !== undefined
          ? { value: project.metadata.openapi, file: projectFile }
          : packageFile && manifest.nx?.metadata?.openapi !== undefined
            ? { value: manifest.nx.metadata.openapi, file: packageFile }
            : undefined;
      const explicit = metadata !== undefined;
      if (!explicit && !entries.length) return [];
      const source = metadata?.file ?? entries[0];
      const name =
        project.name ??
        manifest.nx?.name ??
        manifest.name ??
        posix.basename(root).toLowerCase();
      try {
        if (!explicit && entries.length > 1) {
          throw new Error(
            `Multiple OpenAPI entrypoints in "${root}": ${entries.sort().join(', ')}. Set metadata.openapi.entry in project.json to select one.`,
          );
        }

        const openapi = parseOpenApiContractMetadata(
          explicit ? metadata.value : { entry: posix.basename(entries[0]) },
          source,
        );
        const other = names.get(name);
        if (other) {
          throw new Error(
            `${source}: OpenAPI project name "${name}" is also used by ${other}. Choose a unique name in project.json.`,
          );
        }
        names.set(name, source);
        return [
          {
            root,
            name,
            source,
            openapi,
            projectFile,
            packageFile,
            project,
            manifest,
            explicit,
          },
        ];
      } catch (cause) {
        if (!onError) throw cause;
        onError(root, source, name, cause, !projectFile && !packageFile);
        return [];
      }
    },
  );
}
