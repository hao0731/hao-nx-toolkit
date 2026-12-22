import {
  DependencyType,
  validateDependency,
  type CreateDependencies,
  type ProjectConfiguration,
} from '@nx/devkit';
import {
  diagnostic,
  scannedRoots,
  startDependencyDiagnostics,
} from '../diagnostics/graph';
import {
  codegenProjectFiles,
  parseProtobufPluginOptions,
  registrations,
  scansManifest,
} from '../config/plugin';
import { isDeepStrictEqual } from 'node:util';
import { posix } from 'node:path';
import {
  assertWorkingDirectoryOutsideOutput,
  codegenManifest,
  overlaps,
} from '../config/codegen';
import { bundleOutput, protobufBundleExecutor } from '../devkit/contract';
import {
  declaredOutputs,
  isPeerCodegenOutput,
  shadowedAsyncApiOutput,
  validateBundles,
  type ContractOutput,
} from './validate-bundles';
import { checkProjectName } from '../generators/locations';

import {
  codegenExecutor,
  loadGraphCodegen,
  validateCodegenTarget,
} from './validate-generated';

export const createDependencies: CreateDependencies = (rawOptions, context) => {
  const { workspaceRoot, projects, filesToProcess, fileMap } = context;
  const report =
    parseProtobufPluginOptions(rawOptions).onGraphError === 'report'
      ? startDependencyDiagnostics(workspaceRoot, rawOptions)
      : undefined;
  const configured = registrations(context.nxJsonConfiguration);
  // Nx passes the entire graph to every dependency hook. When node inference
  // has run, its actual file scopes also distinguish identical options.
  const scanned = scannedRoots(workspaceRoot, rawOptions);
  const owned = new Set(
    Object.entries(projects).flatMap(([name, { root }]) => {
      if (configured.length < 2) return [name];
      const files = codegenProjectFiles(workspaceRoot, root);
      const matching = configured.filter((entry) =>
        files.some((file) => scansManifest(entry, posix.join(root, file))),
      );
      // Keep validating explicitly declared targets outside inference scopes.
      if (!matching.length) return [name];
      const inScope = scanned
        ? scanned.has(root)
        : matching.some((entry) =>
            isDeepStrictEqual(
              (typeof entry === 'string' ? undefined : entry.options) ?? {},
              rawOptions ?? {},
            ),
          );
      return inScope ? [name] : [];
    }),
  );
  const recover = (project: string, file: string, cause: unknown) => {
    if (!owned.has(project)) {
      // Peer paths still participate in collision checks. Suppress only
      // errors that the owning registration can report or throw itself.
      diagnostic(cause, file, 'PROTOBUF_GRAPH_DEPENDENCY', project);
      return;
    }
    if (!report) throw cause;
    report(project, file, 'PROTOBUF_GRAPH_DEPENDENCY', cause);
  };
  const scoped = !!report || configured.length > 1;
  const invalidCodegenOwners = new Set<string>();
  const outputs = declaredOutputs(
    projects,
    scoped
      ? ({ project, executor }, cause) => {
          // Foreign plugins validate their own declarations. Protobuf uses
          // their discoverable paths only to check for conflicts.
          if (executor !== codegenExecutor) return;
          invalidCodegenOwners.add(project);
          const owner = projects[project];
          const file = owner.metadata?.protobufCodegen
            ? codegenManifest
            : 'project.json';
          recover(project, posix.join(owner.root, file), cause);
        }
      : undefined,
  );
  if (scoped) {
    validateScopedBundles(workspaceRoot, projects, owned, outputs, recover);
  } else {
    validateBundles(workspaceRoot, projects, [], outputs);
  }
  const generated = Object.entries(projects)
    .filter(
      ([name, project]) =>
        owned.has(name) && project.metadata?.protobufCodegen === true,
    )
    .flatMap(([source, project]) => {
      const sourceFile = posix.join(project.root, codegenManifest);
      try {
        const settings = loadGraphCodegen(
          workspaceRoot,
          project.root,
          context.nxJsonConfiguration,
        );
        if (!report) validateCodegenTarget(source, projects, settings);
        return [{ source, sourceFile, settings }];
      } catch (cause) {
        recover(source, sourceFile, cause);
        return [];
      }
    });
  const otherOutputs = outputs.filter(isPeerCodegenOutput);
  const protobufOutputs = outputs.filter(
    ({ executor }) => executor === codegenExecutor,
  );
  const links = [];
  for (const { source, sourceFile, settings } of generated) {
    // Both writers on a shared project read its diagnostics. Report the
    // collision independently of edge inference so the bundle stays linked.
    if (report) {
      try {
        const outputs: ContractOutput[] = otherOutputs.filter(
          ({ project }) => project === source,
        );
        const shadowed = shadowedAsyncApiOutput(
          workspaceRoot,
          source,
          projects[source],
        );
        if (shadowed) outputs.push(shadowed);
        for (const output of outputs) {
          if (
            output.path === '.' ||
            overlaps(settings.outputPath, output.path)
          ) {
            report(
              source,
              sourceFile,
              'PROTOBUF_GRAPH_DEPENDENCY',
              new Error(
                `Protobuf output "${settings.outputPath}" overlaps output "${output.path}" from "${output.owner}". Set a separate outputDirectory in "${sourceFile}" and update the Buf template to match.`,
              ),
            );
          }
        }
      } catch (cause) {
        recover(source, sourceFile, cause);
      }
    }
    try {
      if (settings.workingDirectory !== undefined) {
        for (const { path } of otherOutputs) {
          assertWorkingDirectoryOutsideOutput(
            sourceFile,
            settings.workingDirectory,
            path,
            false,
          );
        }
        for (const { path } of protobufOutputs) {
          assertWorkingDirectoryOutsideOutput(
            sourceFile,
            settings.workingDirectory,
            path,
          );
        }
      }
    } catch (cause) {
      recover(source, sourceFile, cause);
    }
    try {
      const target = settings.contract;
      checkProjectName(target);
      if (
        source === target ||
        !Object.hasOwn(projects, target) ||
        projects[target].metadata?.protobuf?.config !== 'buf.yaml'
      ) {
        throw new Error(
          `"${sourceFile}" must name a separate Protobuf contract project. Check the contract name and metadata.protobuf. Check target overrides and plugin registration.`,
        );
      }
      const contract = projects[target];
      if (
        report &&
        typeof contract.metadata?.protobufModule !== 'string' &&
        !Object.values(contract.targets ?? {}).some(
          ({ executor }) => executor === protobufBundleExecutor,
        )
      ) {
        throw new Error(
          `"${sourceFile}" cannot link "${target}" without a validated Protobuf contract. Check its buf.yaml and plugin registration.`,
        );
      }
      if (
        !fileMap.projectFileMap[source]?.some(({ file }) => file === sourceFile)
      ) {
        throw new Error(
          `"${sourceFile}" must belong to "${source}" in the Nx file map. Remove any rule ignoring this file.`,
        );
      }
      if (
        !report &&
        !filesToProcess.projectFileMap[source]?.some(
          ({ file }) => file === sourceFile,
        )
      )
        continue;
      const dependency = {
        source,
        target,
        type: DependencyType.static as const,
        sourceFile,
      };
      validateDependency(dependency, context);
      if (report) {
        links.push({ source, target, type: DependencyType.implicit as const });
        // Discovery can already have reported an authored target conflict.
        // Keep the edge but avoid a duplicate error for the absent target.
        if (
          !invalidCodegenOwners.has(source) &&
          !projects[source].metadata?.contractDiagnostics?.protobuf?.some(
            ({ file, code }: { file: string; code: string }) =>
              file === sourceFile && code === 'PROTOBUF_GRAPH_MANIFEST',
          )
        ) {
          validateCodegenTarget(source, projects, settings);
        }
      } else {
        links.push(dependency);
      }
    } catch (cause) {
      recover(source, sourceFile, cause);
    }
  }
  return links;
};

// Validate each participating project against the complete set of peer roots
// and declared outputs. Ownership checks still see peers with a reported error.
function validateScopedBundles(
  workspaceRoot: string,
  projects: Record<string, ProjectConfiguration>,
  owned: ReadonlySet<string>,
  outputs: ReturnType<typeof declaredOutputs>,
  recover: (project: string, file: string, cause: unknown) => void,
) {
  const subjects = Object.entries(projects).filter(
    ([name, project]) =>
      owned.has(name) &&
      (project.metadata?.protobuf ||
        project.metadata?.protobufCodegen ||
        Object.values(project.targets ?? {}).some(
          ({ executor }) =>
            executor === '@hao-nx-toolkit/protobuf:check-deletions',
        )),
  );
  const images = Object.entries(projects).flatMap(([name, project]) =>
    Object.entries(project.targets ?? {}).flatMap(([target, config]) => {
      if (config.executor !== protobufBundleExecutor) return [];
      const owner = `${name}:${target}`;
      try {
        return [{ path: bundleOutput(config, owner), owner, project: name }];
      } catch (cause) {
        recover(name, posix.join(project.root, 'buf.yaml'), cause);
        return [];
      }
    }),
  );
  const peers = Object.fromEntries(
    Object.entries(projects).map(([name, project]) => [
      name,
      {
        ...project,
        metadata: undefined,
        targets: Object.fromEntries(
          Object.entries(project.targets ?? {}).filter(
            ([, { executor }]) =>
              executor !== '@hao-nx-toolkit/protobuf:check-deletions',
          ),
        ),
      },
    ]),
  );
  for (const [name, project] of subjects) {
    const file = project.metadata?.protobufCodegen
      ? codegenManifest
      : project.metadata?.protobuf
        ? 'buf.yaml'
        : 'project.json';
    try {
      validateBundles(
        workspaceRoot,
        { ...peers, [name]: project },
        images,
        outputs,
      );
    } catch (cause) {
      recover(name, posix.join(project.root, file), cause);
    }
  }
}
