import {
  DependencyType,
  validateDependency,
  type CreateDependencies,
  type ProjectGraph,
  type RawProjectGraphDependency,
  type TargetConfiguration,
  type TargetDependencyConfig,
} from '@nx/devkit';
import { posix } from 'node:path';
import { existsSync } from 'node:fs';
import { readOpenApiGoPluginOptions } from '../config/plugin';
import {
  checkGeneratedExecutor,
  codegenExecutor,
  codegenInputs,
} from './create-nodes';
import { codegenOutputPaths } from './paths';
import { getCoreDevkit, getGeneratedProjectConfig } from './load';

export const createDependencies: CreateDependencies = async (
  _options,
  context,
) => {
  const { projects, workspaceRoot, fileMap, filesToProcess } = context;
  const { onOpenApiGoError } = context as typeof context & {
    onOpenApiGoError?: (source: string, marker: string, error: unknown) => void;
  };
  const dependencies: RawProjectGraphDependency[] = [];
  const scopedReport =
    onOpenApiGoError &&
    context.nxJsonConfiguration.plugins?.some(
      (entry) =>
        typeof entry !== 'string' &&
        entry.plugin === '@hao-nx-toolkit/openapi-go' &&
        (entry.include || entry.exclude),
    );
  const generated = Object.entries(projects).flatMap(([source, project]) => {
    const marker = posix.join(project.root, 'openapi-go.json');
    if (
      scopedReport &&
      project.metadata?.openApiGoCodegen !== true &&
      !project.metadata?.contractDiagnostics?.['openapi-go']?.some(
        ({ file }: { file: string }) => file === marker,
      )
    )
      return [];
    return existsSync(posix.join(workspaceRoot, marker))
      ? [{ source, project, marker }]
      : [];
  });
  if (!generated.length) return [];
  const { codegenTargetName, checkGeneratedTargetName } =
    readOpenApiGoPluginOptions(context.nxJsonConfiguration);
  const {
    resolveOpenApiContract,
    parseOpenApiContractMetadata,
    createBundleDependency,
    createBundleInput,
  } = getCoreDevkit();
  const {
    assertNoBundleOutputOverlap,
    assertOutputOwnership,
    assertNoOutputSymlinks,
    readGeneratedProject,
  } = await getGeneratedProjectConfig();
  const projectRoots = Object.entries(projects).map(([name, project]) => ({
    ...project,
    name,
  }));

  const fileOwners = new Map<string, string>();
  for (const [owner, files] of Object.entries(fileMap.projectFileMap)) {
    for (const { file } of files) fileOwners.set(file, owner);
  }

  const graph: ProjectGraph = {
    nodes: Object.fromEntries(
      Object.entries(projects).map(([name, data]) => [
        name,
        { name, type: 'lib', data },
      ]),
    ),
    dependencies: {},
  };
  for (const item of generated) {
    try {
      validateGeneratedProject(item);
    } catch (error) {
      if (!onOpenApiGoError) throw error;
      onOpenApiGoError(item.source, item.marker, error);
    }
  }
  return dependencies;

  function validateGeneratedProject({
    source,
    project,
    marker,
  }: (typeof generated)[number]) {
    const settings = readGeneratedProject(workspaceRoot, project.root);
    for (const file of [marker, settings.config]) {
      if (fileOwners.get(file) !== source) {
        throw new Error(
          `"${file}" is missing from the Nx file map for "${source}". Track it in the generated project and remove rules that ignore it.`,
        );
      }
    }
    for (const file of settings.templateFiles) {
      const owner = fileOwners.get(file);
      if (!owner) {
        throw new Error(
          `"${settings.config}" template "${file}" must belong to a project in the Nx file map. Track it in a project and remove rules that ignore it.`,
        );
      }
      if (owner !== source) {
        const declared = project.implicitDependencies ?? [];
        if (!declared.includes(owner) || declared.includes(`!${owner}`)) {
          throw new Error(
            `"${settings.config}" template "${file}" belongs to project "${owner}". Add "${owner}" to the implicitDependencies of "${source}".`,
          );
        }
      }
    }
    const target = settings.manifest.contract;
    const contractMetadata = Object.hasOwn(projects, target)
      ? projects[target].metadata
      : undefined;
    // Core records validated participants even if the effective bundle target
    // gets replaced. Keep that relationship independent of task wiring.
    const knownContract =
      onOpenApiGoError &&
      typeof contractMetadata?.openapiContractSource === 'string';
    if (knownContract) {
      assertSeparateContract();
      parseOpenApiContractMetadata(contractMetadata.openapi, target);
      linkContract();
    }

    let contract;
    try {
      contract = resolveOpenApiContract(graph, target);
    } catch (cause) {
      throw new Error(
        `"${marker}" contract "${target}" cannot be linked. ${(cause as Error).message}`,
        { cause },
      );
    }
    assertSeparateContract();
    if (!onOpenApiGoError) assertSafeOutput();
    const bundleDependency = createBundleDependency(contract);
    if (onOpenApiGoError && !knownContract) linkContract();
    const codegen = requireBundleTarget(
      project.targets?.[codegenTargetName],
      codegenExecutor,
      bundleDependency,
      `${source}:${codegenTargetName}`,
    );
    const output = codegen.outputs?.[0];
    if (
      codegen.outputs?.length !== 1 ||
      !output ||
      !codegenOutputPaths(
        project.root,
        settings.manifest.outputDirectory,
        settings.outputDirectory,
      ).includes(output)
    ) {
      throw new Error(
        `${source}:${codegenTargetName} outputs must retain the directory from "${marker}". Remove the outputs override.`,
      );
    }
    if (codegen.cache) {
      const inputs = new Set(
        codegen.inputs?.map((input) => JSON.stringify(input)),
      );
      const hasExclusions = codegen.inputs?.some((input) =>
        typeof input === 'string'
          ? input.startsWith('!')
          : 'fileset' in input && input.fileset.startsWith('!'),
      );
      const required = codegenInputs(
        project.root,
        settings,
        createBundleInput(contract),
      );
      if (
        hasExclusions ||
        required.some((input) => !inputs.has(JSON.stringify(input)))
      ) {
        throw new Error(
          `${source}:${codegenTargetName} inputs must retain the inferred bundle, source and tool inputs. Remove the inputs override or set cache to false.`,
        );
      }
    }
    if (settings.manifest.generatedMode === 'committed') {
      const drift = requireBundleTarget(
        project.targets?.[checkGeneratedTargetName],
        checkGeneratedExecutor,
        bundleDependency,
        `${source}:${checkGeneratedTargetName}`,
      );
      if (drift.cache !== false || drift.outputs?.length !== 0) {
        throw new Error(
          `${source}:${checkGeneratedTargetName} must remain uncached with no outputs. Remove the cache or outputs overrides.`,
        );
      }
    }

    if (onOpenApiGoError) assertSafeOutput();
    else linkContract();

    function assertSeparateContract() {
      if (source === target) {
        throw new Error(
          `"${marker}" must point to a separate contract project.`,
        );
      }
    }

    function linkContract() {
      if (
        onOpenApiGoError ||
        (filesToProcess.projectFileMap[source] ?? []).some(
          ({ file }) => file === marker,
        )
      ) {
        const dependency = {
          source,
          target,
          type: DependencyType.static as const,
          sourceFile: marker,
        };
        validateDependency(dependency, context);
        // Report-mode validation depends on the native config and templates,
        // which can change even if Nx reuses the unchanged marker's file data.
        dependencies.push(
          onOpenApiGoError
            ? { source, target, type: DependencyType.implicit }
            : dependency,
        );
      }
    }

    function assertSafeOutput() {
      assertOutputOwnership(
        workspaceRoot,
        source,
        settings.outputDirectory,
        projectRoots,
        !!onOpenApiGoError,
      );
      assertNoOutputSymlinks(workspaceRoot, settings.outputFile);
      assertNoBundleOutputOverlap(
        workspaceRoot,
        settings.outputDirectory,
        graph,
        { reportForContract: onOpenApiGoError ? target : undefined },
      );
    }
  }
};

function requireBundleTarget(
  config: TargetConfiguration | undefined,
  executor: string,
  dependency: TargetDependencyConfig,
  id: string,
): TargetConfiguration {
  if (config?.executor !== executor) {
    throw new Error(
      `${id} must use ${executor}. Remove the conflicting target or rename the OpenAPI Go target in nx.json.`,
    );
  }
  const [actual] = config.dependsOn ?? [];
  if (
    config.dependsOn?.length !== 1 ||
    !actual ||
    typeof actual === 'string' ||
    actual.target !== dependency.target ||
    !Array.isArray(actual.projects) ||
    actual.projects.length !== 1 ||
    actual.projects[0] !== (dependency.projects as string[])[0] ||
    actual.params !== 'ignore'
  ) {
    throw new Error(
      `${id} must depend directly on the contract bundle. Remove the dependsOn override.`,
    );
  }
  return config;
}
