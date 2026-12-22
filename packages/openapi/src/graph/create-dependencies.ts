import type { CreateDependencies } from '@nx/devkit';
import { posix } from 'node:path';
import {
  bundleOutputDiagnostic,
  startDependencyDiagnostics,
  targetDiagnostic,
} from '../diagnostics/graph';
import { realpathSync } from 'node:fs';
import {
  parseOpenApiContractMetadata,
  parseOpenApiPluginOptions,
  resolveWorkspacePath,
} from '../config';
import { readOpenApiPluginOptions } from '../devkit';
import {
  bundleLocations,
  rejectBundleSourceOverlap,
  rejectDeclaredBundleInputOverlap,
  rejectExistingOutputOverlap,
  rejectReservedOutputOverlap,
  codegenOutputReservations,
} from '../config/bundle-output';
import {
  checkSourceOwner,
  checkTrackedSourcePath,
  visitContractSources,
} from '../config/contract-sources';
import { sourceInputs } from './create-nodes';
import { requireCoreTaskOrder } from '../config/task-order';

const lintExecutor = '@hao-nx-toolkit/openapi:lint';
const bundleExecutor = '@hao-nx-toolkit/openapi:bundle';
const breakingExecutor = '@hao-nx-toolkit/openapi:breaking';
const managedExecutors = new Set([
  lintExecutor,
  bundleExecutor,
  breakingExecutor,
]);
export const createDependencies: CreateDependencies = (rawOptions, context) => {
  const { fileMap, projects, workspaceRoot, nxJsonConfiguration } = context;
  const coreConfigured = nxJsonConfiguration.plugins?.some(
    (registration) =>
      (typeof registration === 'string'
        ? registration
        : registration.plugin) === '@hao-nx-toolkit/openapi',
  );
  const options = coreConfigured
    ? readOpenApiPluginOptions(nxJsonConfiguration)
    : undefined;
  const report =
    (options ?? parseOpenApiPluginOptions(rawOptions)).onGraphError === 'report'
      ? startDependencyDiagnostics(workspaceRoot, rawOptions)
      : undefined;
  const owners = new Map<string, string>();
  for (const [name, files] of Object.entries(fileMap.projectFileMap)) {
    for (const { file } of files) owners.set(file, name);
  }
  const canonicalWorkspace = realpathSync(workspaceRoot);
  const foreignOutputs = new Map(
    Object.entries(projects).flatMap(([name, project]) => {
      const targets = Object.fromEntries(
        Object.entries(project.targets ?? {}).filter(
          ([, { executor }]) =>
            executor === '@hao-nx-toolkit/openapi-go:codegen' ||
            /^@hao-nx-toolkit\/(?:asyncapi|protobuf):(?:bundle|codegen)$/.test(
              executor ?? '',
            ),
        ),
      );
      return Object.keys(targets).length
        ? [[name, { ...project, targets }] as const]
        : [];
    }),
  );
  let bundles = report
    ? bundleLocations(workspaceRoot, projects, (name, cause) => {
        const project = projects[name];
        const discovered = project.metadata?.openapiContractSource;
        const source =
          typeof discovered === 'string'
            ? discovered
            : posix.join(project.root, 'project.json');
        report(name, source, bundleOutputDiagnostic, cause);
      })
    : undefined;
  let reservations: ReturnType<typeof codegenOutputReservations> | undefined;

  for (const [name, project] of Object.entries(projects)) {
    const discovered = project.metadata?.openapiContractSource;
    if (
      !project.metadata?.openapi ||
      (!(report && typeof discovered === 'string') &&
        !Object.values(project.targets ?? {}).some(
          ({ executor }) =>
            executor !== undefined && managedExecutors.has(executor),
        ))
    )
      continue;
    const configurationSource =
      report && typeof discovered === 'string'
        ? discovered
        : posix.join(project.root, 'project.json');
    let source = configurationSource;
    function reportTargetError(cause: unknown) {
      if (!report) throw cause;
      report(name, configurationSource, targetDiagnostic, cause);
    }

    try {
      if (options) {
        let targetsReplaced = false;
        for (const [setting, executor] of [
          ['lintTargetName', lintExecutor],
          ['bundleTargetName', bundleExecutor],
          ['breakingTargetName', breakingExecutor],
        ] as const) {
          const targetName = options[setting];
          const target = project.targets?.[targetName];
          if (target?.executor !== executor) {
            targetsReplaced = true;
            reportTargetError(
              new Error(
                `${project.root}: OpenAPI project "${name}:${targetName}" must use ${executor}. Remove the conflicting target or choose a different ${setting} in nx.json.`,
              ),
            );
          } else if (executor === breakingExecutor && target.cache === true) {
            reportTargetError(
              new Error(
                `${project.root}: OpenAPI project "${name}:${targetName}" must not be cached. Remove cache: true so each run can resolve the current baseline.`,
              ),
            );
          }
        }
        if (!targetsReplaced) {
          try {
            requireCoreTaskOrder(project, name, options);
          } catch (cause) {
            reportTargetError(cause);
          }
        }
      }
      const openapi = parseOpenApiContractMetadata(
        project.metadata.openapi,
        `Project "${name}"`,
      );
      for (const [targetName, target] of Object.entries(
        project.targets ?? {},
      )) {
        if (
          !target.cache ||
          (target.executor !== lintExecutor &&
            target.executor !== bundleExecutor)
        )
          continue;
        const required = sourceInputs(
          openapi.additionalInputs,
          `Project "${name}"`,
        );
        const inputs = new Set(
          target.inputs?.map((input) => JSON.stringify(input)),
        );
        const hasExclusions = target.inputs?.some(
          (input) =>
            (typeof input === 'string' && input.startsWith('!')) ||
            (typeof input === 'object' &&
              'fileset' in input &&
              input.fileset.startsWith('!')),
        );
        if (
          hasExclusions ||
          required.some((input) => !inputs.has(JSON.stringify(input)))
        ) {
          reportTargetError(
            new Error(
              `${name}:${targetName} inputs must retain the inferred OpenAPI source filesets and tool inputs. Remove the inputs override or set cache to false.`,
            ),
          );
        }
      }
      const allowedProjects = new Set([
        name,
        ...(project.implicitDependencies ?? []),
      ]);
      const outputLocations = (bundles ??= bundleLocations(
        workspaceRoot,
        projects,
      ));
      for (const location of outputLocations) {
        if (location.owner === name) {
          try {
            rejectExistingOutputOverlap(
              workspaceRoot,
              foreignOutputs,
              location,
              project.root,
              [],
            );
            rejectReservedOutputOverlap(
              location,
              (reservations ??= codegenOutputReservations(
                workspaceRoot,
                projects,
                nxJsonConfiguration.plugins,
                report !== undefined,
              )),
            );
          } catch (cause) {
            if (!report) throw cause;
            report(name, source, bundleOutputDiagnostic, cause);
          }
        }
      }
      try {
        rejectDeclaredBundleInputOverlap(
          outputLocations,
          workspaceRoot,
          project.root,
          openapi.additionalInputs,
          `Project "${name}"`,
        );
      } catch (cause) {
        if (!report) throw cause;
        report(name, source, 'OPENAPI_GRAPH_INPUT', cause);
      }
      source = posix.join(project.root, openapi.entry);
      visitContractSources(
        workspaceRoot,
        project.root,
        openapi,
        checkFile,
        (plugin) => Object.hasOwn(context.externalNodes ?? {}, 'npm:' + plugin),
        undefined,
        report &&
          ((cause, file) => report(name, file, 'OPENAPI_GRAPH_INPUT', cause)),
      );

      function checkFile(file: string, source: string, kind: string): string {
        const path = resolveWorkspacePath(
          workspaceRoot,
          file,
          `${source} input`,
        );
        rejectBundleSourceOverlap(outputLocations, file, path, kind);
        checkSourceOwner(file, source, owners.get(file), name, allowedProjects);
        checkTrackedSourcePath(file, source, path, canonicalWorkspace);
        return path;
      }
    } catch (cause) {
      if (!report) throw cause;
      report(name, source, 'OPENAPI_GRAPH_INPUT', cause);
    }
  }
  // Nx supplies the cross-project edges from implicitDependencies.
  return [];
};
