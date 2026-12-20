import {
  createProjectGraphAsync,
  logger,
  readNxJson,
  type ProjectGraph,
  type Tree,
} from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { devNull } from 'node:os';
import { join, posix } from 'node:path';
import { resolveCorePeer } from '../../config/core-peer';
import { readOpenApiGoPluginOptions } from '../../config/plugin';
import {
  assertNoOutputSymlinks,
  assertOutputOwnership,
  readGeneratedProject,
} from '../../config/project';
import type { CodegenExecutorSchema } from '../../executors/codegen/schema';
import { codegenExecutor } from '../../graph/create-nodes';
import { readConnections } from '../../graph/connections';
import { getCoreDevkit } from '../../graph/load';
import { literalGlob } from '../../graph/paths';
import {
  resolveOapiCodegen,
  testedOapiCodegenVersion,
} from '../../tools/oapi-codegen';

function report(category: string, label: string, error: unknown) {
  logger.warn(
    `[${category}] ${label} — ${error instanceof Error ? error.message : String(error)}`,
  );
}

function go(cwd: string, args: string[]) {
  return execFileSync('go', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GOTOOLCHAIN: 'local' },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10_000,
  }).trim();
}

function reportTool(
  root: string,
  cwd: string,
  label: string,
  options: CodegenExecutorSchema = {},
) {
  try {
    const tool = resolveOapiCodegen({ ...options, cwd, workspaceRoot: root });
    logger.info(
      `  ${label} oapi-codegen: ${tool.version ?? 'version unavailable'} (${tool.source}, ${tool.command})`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report(
      message.includes('Cannot find executable')
        ? 'tool missing'
        : 'tool configuration',
      label,
      `${message} Install with go install github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v${testedOapiCodegenVersion}, or configure the generation target to use a pinned tool.`,
    );
  }
}

function reportConsumers(
  graph: ProjectGraph,
  generated: string,
  codegen: string,
  output: string,
) {
  const outputGlob = literalGlob(output);
  for (const node of Object.values(graph.nodes)) {
    if (node.name === generated) continue;
    const edge = graph.dependencies[node.name]?.some(
      ({ target }) => target === generated,
    );
    const connections = readConnections(node.data);
    for (const [target, config] of Object.entries(node.data.targets ?? {})) {
      const previous = connections.find(
        (connection) =>
          connection.generated === generated && connection.target === target,
      );
      const stale =
        previous &&
        (previous.codegen !== codegen || previous.output !== outputGlob);
      const linked = config.dependsOn?.some((dependency) =>
        typeof dependency === 'string'
          ? dependency === `${generated}:${codegen}` ||
            (edge && dependency === `^${codegen}`)
          : dependency.target === codegen &&
            (dependency.projects === generated ||
              (Array.isArray(dependency.projects) &&
                dependency.projects.includes(generated)) ||
              (edge && dependency.dependencies === true)),
      );
      if (
        !previous &&
        !linked &&
        !(edge && (target === 'build' || target === 'test'))
      )
        continue;
      const input = config.inputs?.some(
        (entry) =>
          typeof entry === 'object' &&
          'dependentTasksOutputFiles' in entry &&
          entry.dependentTasksOutputFiles === outputGlob,
      );
      if (!stale && edge && linked && input) {
        logger.info(
          `  Consumer: ${node.name}:${target} → ${generated}:${codegen}`,
        );
      } else {
        report(
          'consumer configuration',
          `${node.name}:${target}`,
          `Check the project edge, ${codegen} prerequisite and output input. Run pnpm nx g @hao-nx-toolkit/openapi-go:connect --consumer=${node.name} --generated=${generated} --targets=${target}.`,
        );
      }
    }
  }
}

export default async function doctorGenerator(tree: Tree): Promise<void> {
  const root = tree.root;
  let goAvailable = false;
  try {
    logger.info(`Go: ${go(root, ['version'])}`);
    goAvailable = true;
  } catch (error) {
    report(
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'tool missing'
        : 'tool error',
      'Go',
      'Install Go for the consumer module and make go available on PATH.',
    );
  }

  try {
    logger.info(`Core: ${resolveCorePeer(root)}`);
  } catch (error) {
    report('Core dependency', 'OpenAPI Core peer', error);
    reportTool(root, root, 'Workspace');
    return;
  }
  const nx = readNxJson(tree) ?? {};
  const core = getCoreDevkit();
  let codegen: string;
  let drift: string;
  try {
    core.readOpenApiPluginOptions(nx);
    const { codegenTargetName, checkGeneratedTargetName } =
      readOpenApiGoPluginOptions(nx);
    codegen = codegenTargetName;
    drift = checkGeneratedTargetName;
  } catch (error) {
    report('configuration', 'OpenAPI plugins', error);
    reportTool(root, root, 'Workspace');
    return;
  }
  logger.info(`OpenAPI Go targets: ${codegen}, ${drift}`);

  const reportModule = (cwd: string, label: string) => {
    if (!goAvailable) return;
    try {
      const module = go(cwd, ['env', 'GOMOD']);
      if (!module || module.toLowerCase() === devNull.toLowerCase()) {
        report(
          'module configuration',
          label,
          'No Go module found. Run go mod init in the module directory or move the generated project into an existing Go module.',
        );
      } else {
        logger.info(`  ${label} Go module: ${module}`);
      }
    } catch (error) {
      report('module configuration', label, error);
    }
  };

  try {
    const graph = await createProjectGraphAsync();
    const projects = Object.values(graph.nodes).map(({ name, data }) => ({
      name,
      root: data.root,
    }));
    const generated = projects.filter(({ root: directory }) =>
      existsSync(join(root, directory, 'openapi-go.json')),
    );
    if (!generated.length) {
      logger.info(
        'No OpenAPI Go generated projects. Run pnpm nx g @hao-nx-toolkit/openapi-go:server, :client or :models with --contract.',
      );
      reportModule(root, 'Workspace');
      reportTool(root, root, 'Workspace');
    }
    for (const project of generated) {
      const { name } = project;
      try {
        const settings = readGeneratedProject(root, project.root);
        assertOutputOwnership(root, name, settings.outputDirectory, projects);
        assertNoOutputSymlinks(root, settings.outputFile);
        const contract = core.resolveOpenApiContract(
          graph,
          settings.manifest.contract,
        );
        const folder = join(root, settings.outputDirectory);
        if (existsSync(folder) && !statSync(folder).isDirectory()) {
          throw new Error(
            `"${settings.outputDirectory}" is a file. Move it to make room for the generated directory.`,
          );
        }
        logger.info(
          `${name}: ${settings.manifest.generatedMode} → ${settings.outputDirectory} (${existsSync(folder) ? 'present' : 'not generated yet'})`,
        );
        logger.info(
          `  Bundle: ${contract.name}:${contract.bundle.target} (${contract.bundle.output})`,
        );
        reportModule(settings.projectDirectory, name);
        const target = graph.nodes[name].data.targets?.[codegen];
        if (target?.executor !== codegenExecutor)
          throw new Error(
            `No OpenAPI Go target named "${codegen}". Check the plugin registration and manifest.`,
          );
        const base = target.options as CodegenExecutorSchema | undefined;
        reportTool(root, settings.projectDirectory, name, base);
        for (const [configuration, overrides] of Object.entries(
          target.configurations ?? {},
        )) {
          reportTool(
            root,
            settings.projectDirectory,
            `${name}:${configuration}`,
            { ...base, ...overrides },
          );
        }
        logger.info(`  pnpm nx run ${name}:${codegen}`);
        if (settings.manifest.generatedMode === 'committed')
          logger.info(`  pnpm nx run ${name}:${drift}`);
        reportConsumers(
          graph,
          name,
          codegen,
          posix.normalize(settings.outputFile),
        );
      } catch (error) {
        report('configuration', name, error);
      }
    }
  } catch (error) {
    report('configuration', 'OpenAPI Go project graph', error);
  }
}
