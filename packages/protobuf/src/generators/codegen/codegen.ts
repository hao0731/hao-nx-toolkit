import {
  addProjectConfiguration,
  createProjectGraphAsync,
  getProjects,
  readNxJson,
  type ProjectGraph,
  type Tree,
} from '@nx/devkit';
import { lstatSync } from 'node:fs';
import { stringify } from 'yaml';
import { loadCodegen } from '../../tools/codegen-identity';
import { readLocalTemplate } from '../../config/template';
import {
  assertWorkingDirectoryOutsideOutput,
  codegenManifest,
  readCodegenManifest,
} from '../../config/codegen';
import {
  parseProtobufPluginOptions,
  registrations,
  registrationsForProjectManifest,
  scansManifest,
  workspaceCodegenRuntime,
} from '../../config/plugin';
import {
  assertCodegenTarget,
  codegenTarget,
  assertDriftTarget,
  driftTarget,
} from '../../graph/validate-generated';
import {
  matchingDefaults,
  mergeContractTarget,
} from '../contract/target-defaults';
import { protobufPlugin } from '../../devkit';
import {
  assertCanAddProjectRoot,
  effectiveWorkspaceGraph,
} from '../contract/preflight';
import connect, { planConnection } from '../connect/connect';
import {
  checkLocation,
  checkProjectName,
  projectAt,
  relativePath,
} from '../locations';
import {
  candidateProject,
  validateProspectiveProject,
} from '../prospective-graph';
import { otherCodegenOutputs } from '../../graph/validate-bundles';
import type { CodegenOptions } from './schema';
import { projectTags } from '../tags';

export default function codegen(tree: Tree, options: CodegenOptions) {
  const { name, contract, preset, generatedMode = 'committed' } = options;
  checkProjectName(name);
  checkProjectName(contract);
  if (preset !== 'go-grpc' && preset !== 'java-grpc' && preset !== 'custom')
    throw new Error('Select the go-grpc, java-grpc or custom preset.');
  if (options.template !== undefined && preset !== 'custom') {
    throw new Error('Use --template with the custom preset.');
  }
  const projects = getProjects(tree);
  if (projects.get(contract)?.metadata?.protobuf?.config !== 'buf.yaml') {
    throw new Error(`"${contract}" must be a Protobuf contract project.`);
  }
  const root = relativePath(
    options.directory ?? `libs/generated/protobuf/${name}`,
    '--directory',
  );
  const outputDirectory = relativePath(
    options.outputDirectory ?? 'generated',
    '--outputDirectory',
  );
  if (root === '.' || name === contract)
    throw new Error(
      'Select a separate generated project below the workspace root.',
    );
  const manifest = {
    contract,
    config: 'buf.gen.yaml',
    outputDirectory,
    generatedMode,
    workingDirectory: options.workingDirectory,
  };
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  const { outputPath } = readCodegenManifest(
    manifestText,
    'protobuf.codegen.json',
    root,
  );
  const templateText =
    preset === 'custom'
      ? readCustomTemplate(tree, options.template, outputDirectory)
      : stringify({
          version: 'v2',
          plugins:
            preset === 'java-grpc'
              ? [
                  {
                    protoc_builtin: 'java',
                    out: outputDirectory + '/messages',
                  },
                  {
                    local: 'protoc-gen-grpc-java',
                    out: outputDirectory + '/grpc',
                  },
                ]
              : ['protoc-gen-go', 'protoc-gen-go-grpc'].map((local) => ({
                  local,
                  out: outputDirectory,
                  opt: 'paths=source_relative',
                })),
        });
  const files = {
    [`${root}/protobuf.codegen.json`]: manifestText,
    [`${root}/buf.gen.yaml`]: templateText,
    ...(generatedMode === 'ephemeral'
      ? {
          [`${root}/.gitignore`]:
            '/' + outputDirectory.replace(/[[\]*?]/g, '\\$&') + '/\n',
        }
      : {}),
  };
  const configPaths = [
    root + '/project.json',
    root + '/package.json',
    ...Object.keys(files),
  ];
  for (const path of [...configPaths, outputPath]) checkLocation(tree, path);
  const tagOptions = projectTags(options.tags);
  const existing = projectAt(tree, name, root);
  if (
    existing &&
    (tagOptions.tags ?? []).every((tag) => existing.tags?.includes(tag)) &&
    Object.entries(files).every(
      ([path, data]) => tree.isFile(path) && tree.read(path, 'utf8') === data,
    )
  ) {
    if (options.consumer !== undefined) {
      return connect(tree, { consumer: options.consumer, generated: name });
    }
    return;
  }
  if (
    existing ||
    [...configPaths, outputPath].some(
      (path) => tree.exists(path) || tree.children(path).length > 0,
    )
  ) {
    throw new Error(
      `Cannot scaffold "${name}" over existing project, settings or output files.`,
    );
  }
  const runtime = workspaceCodegenRuntime(readNxJson(tree) ?? {}, root);
  const {
    cache,
    workingDirectory,
    runtime: executionRuntime,
  } = loadCodegen(
    tree.root,
    root,
    (file) =>
      file === root + '/protobuf.codegen.json' ? manifestText : templateText,
    runtime,
    (absolute, relative) =>
      lstatSync(absolute, { throwIfNoEntry: false })?.isDirectory() === true ||
      tree.children(relative).length > 0,
  );
  const buildMode =
    executionRuntime.type === 'docker' && executionRuntime.mode === 'build';
  preflightGeneratedTargets(
    tree,
    name,
    root,
    { contract, cache, outputPath, templateFile: manifest.config },
    generatedMode,
    tagOptions.tags ?? [],
    buildMode,
  );
  const project = { root, projectType: 'library' as const, ...tagOptions };
  const scaffold = () => {
    addProjectConfiguration(tree, name, project);
    for (const [path, data] of Object.entries(files)) tree.write(path, data);
  };
  const { consumer } = options;
  const finish = (graph?: ProjectGraph) => {
    assertCanAddProjectRoot(tree, root, name, graph);
    const peers = graph
      ? Object.fromEntries(
          Object.entries(graph.nodes).map(([key, { data }]) => [key, data]),
        )
      : Object.fromEntries(projects);
    if (workingDirectory !== undefined) {
      for (const { path } of otherCodegenOutputs(peers)) {
        assertWorkingDirectoryOutsideOutput(
          name,
          workingDirectory,
          path,
          false,
        );
      }
    }
    const entries = registrations(readNxJson(tree) ?? {});
    for (const project of Object.values(peers)) {
      const file = project.root + '/' + codegenManifest;
      const source = tree.read(file, 'utf8');
      if (
        source !== null &&
        (entries.length ? entries : [protobufPlugin]).some((entry) =>
          ['project.json', 'package.json'].some((file) => {
            const path = project.root + '/' + file;
            return tree.isFile(path) && scansManifest(entry, path);
          }),
        )
      ) {
        const peer = readCodegenManifest(source, file, project.root);
        assertWorkingDirectoryOutsideOutput(
          name,
          workingDirectory,
          peer.outputPath,
        );
        assertWorkingDirectoryOutsideOutput(
          file,
          peer.workingDirectory,
          outputPath,
        );
      }
      if (
        project.root !== '.' &&
        (root.startsWith(project.root + '/') ||
          project.root.startsWith(root + '/'))
      ) {
        throw new Error(
          `Generated project "${root}" overlaps "${project.root}".`,
        );
      }
    }
    const applyScaffold = () => {
      if (consumer === undefined) return scaffold();
      const target = inferCodegenName(tree);
      const connectProject = (projects: ProjectGraph) => {
        const apply = planConnection(
          tree,
          projects,
          { consumer, generated: name },
          target,
          outputPath,
          contract,
        );
        scaffold();
        apply();
      };
      return graph
        ? connectProject(graph)
        : createProjectGraphAsync().then(connectProject);
    };
    if (graph) {
      const nx = readNxJson(tree) ?? {};
      const validation = validateProspectiveProject(
        tree,
        { ...candidateProject(tree, name, project), ...files },
        name,
        root,
        (resolved) => {
          for (const entry of registrationsForProjectManifest(
            nx,
            root + '/project.json',
          )) {
            const {
              checkGeneratedTargetName,
              bundleTargetName,
              codegenTargetName,
            } = parseProtobufPluginOptions(
              typeof entry === 'string' ? undefined : entry.options,
            );
            assertCodegenTarget(
              name + ':' + codegenTargetName,
              resolved.targets?.[codegenTargetName],
              root,
              { contract, cache, outputPath, templateFile: manifest.config },
              bundleTargetName,
            );
            if (generatedMode === 'committed')
              assertDriftTarget(
                name + ':' + checkGeneratedTargetName,
                resolved.targets?.[checkGeneratedTargetName],
                contract,
                bundleTargetName,
                buildMode,
              );
          }
        },
      );
      return validation.then(applyScaffold);
    }
    return applyScaffold();
  };
  return effectiveWorkspaceGraph(tree)?.then(finish) ?? finish();
}

function preflightGeneratedTargets(
  tree: Tree,
  name: string,
  root: string,
  settings: Parameters<typeof codegenTarget>[1],
  mode: 'committed' | 'ephemeral',
  tags: string[],
  buildMode: boolean,
) {
  const { contract } = settings;
  const nx = readNxJson(tree) ?? {};
  const entries = registrations(nx);
  for (const entry of entries.length ? entries : [protobufPlugin]) {
    if (!scansManifest(entry, root + '/project.json')) continue;
    const { checkGeneratedTargetName, bundleTargetName, codegenTargetName } =
      parseProtobufPluginOptions(
        typeof entry === 'string' ? undefined : entry.options,
      );
    let generated = codegenTarget(root, settings, bundleTargetName);
    for (const layer of matchingDefaults(
      nx.targetDefaults ?? {},
      codegenTargetName,
      {
        name,
        root,
        tags,
        plugin: protobufPlugin,
        executor: generated.executor,
      },
    ))
      generated = mergeContractTarget(generated, layer);
    assertCodegenTarget(
      `${name}:${codegenTargetName}`,
      generated,
      root,
      settings,
      bundleTargetName,
    );
    if (mode !== 'committed') continue;
    let target = driftTarget(contract, bundleTargetName);
    const defaults = matchingDefaults(
      nx.targetDefaults ?? {},
      checkGeneratedTargetName,
      {
        name,
        root,
        tags,
        plugin: protobufPlugin,
        executor: target.executor,
      },
    );
    for (const layer of defaults) target = mergeContractTarget(target, layer);
    assertDriftTarget(
      `${name}:${checkGeneratedTargetName}`,
      target,
      contract,
      bundleTargetName,
      buildMode,
    );
  }
}

function readCustomTemplate(
  tree: Tree,
  option: string | undefined,
  output: string,
): string {
  if (option === undefined) {
    throw new Error('Supply a workspace-relative Buf v2 file via --template.');
  }
  const file = relativePath(option, '--template');
  checkLocation(tree, file);
  if (!tree.isFile(file)) throw new Error(`Missing Buf template "${file}".`);
  const source = tree.read(file, 'utf8') ?? '';
  readLocalTemplate(source, file, output);
  return source;
}

function inferCodegenName(tree: Tree) {
  const registrations = (readNxJson(tree)?.plugins ?? []).filter(
    (entry) =>
      (typeof entry === 'string' ? entry : entry.plugin) === protobufPlugin,
  );
  const [registration] = registrations;
  if (
    registrations.length !== 1 ||
    (typeof registration === 'object' &&
      (registration.include || registration.exclude))
  ) {
    throw new Error(
      'Cannot resolve a single Protobuf registration for the new project. Scaffold it first, then run connect with the inferred project.',
    );
  }
  return parseProtobufPluginOptions(
    typeof registration === 'object' ? registration.options : undefined,
  ).codegenTargetName;
}
