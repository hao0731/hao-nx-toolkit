import {
  createProjectGraphAsync,
  logger,
  readNxJson,
  type Tree,
} from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveGitBaseline, withFileBaseline } from '../../baseline';
import {
  currentInventory,
  historicalInventory,
  compareInventories,
} from '../../baseline/inventory';
import {
  parseOpenApiContractMetadata,
  resolveBreakingOptions,
  type ResolvedBreakingOptions,
} from '../../config';
import { readOpenApiPluginOptions, resolveOpenApiContract } from '../../devkit';
import { getOasdiffVersion } from '../../tools/oasdiff';
import { resolveRedocly } from '../../tools/redocly';

function report(category: string, label: string, error: unknown) {
  logger.warn(
    `[${category}] ${label} — ${error instanceof Error ? error.message : String(error)}`,
  );
}

function isMissingTool(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ('code' in error && error.code === 'ENOENT') return true;
  return isMissingTool(error.cause);
}

function reportOasdiff(root: string, binary: string | undefined) {
  const label = `oasdiff (${binary ?? 'PATH'})`;
  try {
    logger.info(`${label}: ${getOasdiffVersion({ cwd: root, binary })}`);
  } catch (error) {
    report(isMissingTool(error) ? 'tool missing' : 'tool error', label, error);
  }
}

export default async function doctorGenerator(tree: Tree): Promise<void> {
  const root = tree.root;
  for (const [label, probe] of [
    [
      'Nx',
      () =>
        JSON.parse(
          readFileSync(join(root, 'node_modules/nx/package.json'), 'utf8'),
        ).version as string,
    ],
    ['Redocly', () => resolveRedocly(root).version],
    [
      'Git',
      () =>
        execFileSync('git', ['--version'], {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 10_000,
        }).trim(),
    ],
  ] as const) {
    try {
      logger.info(`${label}: ${probe()}`);
    } catch (error) {
      report(
        isMissingTool(error) ? 'tool missing' : 'tool error',
        label,
        error,
      );
    }
  }

  let options: ReturnType<typeof readOpenApiPluginOptions>;
  try {
    options = readOpenApiPluginOptions(readNxJson(tree) ?? {});
  } catch (error) {
    report('configuration', 'Core plugin', error);
    reportOasdiff(root, undefined);
    return;
  }
  logger.info(
    `Core targets: ${options.lintTargetName}, ${options.bundleTargetName}, ${options.breakingTargetName}`,
  );
  logger.info(`Bundle directory: ${options.bundleDirectory}`);

  const binaries = new Set<string | undefined>();
  try {
    const graph = await createProjectGraphAsync();
    const inventory = currentInventory(graph);
    if (!inventory.size) {
      logger.info(
        'No OpenAPI contracts registered. Run pnpm nx g @hao-nx-toolkit/openapi:contract or @hao-nx-toolkit/openapi:adopt.',
      );
      const effective = resolveBreakingOptions(
        undefined,
        undefined,
        options.breaking,
      );
      try {
        await reportBaseline(root, effective);
      } catch (error) {
        report('baseline unavailable', 'Workspace', error);
      }
    }
    for (const [name] of inventory) {
      try {
        const descriptor = resolveOpenApiContract(graph, name);
        const data = graph.nodes[name].data;
        const metadata = parseOpenApiContractMetadata(
          data.metadata?.openapi,
          name,
        );
        const targetOptions =
          data.targets?.[options.breakingTargetName]?.options;
        const effective = resolveBreakingOptions(
          targetOptions,
          metadata.breaking,
          options.breaking,
        );
        binaries.add(effective.oasdiffBinary);
        logger.info(
          `${name}: ${descriptor.entry} → ${descriptor.bundle.output}`,
        );
        logger.info(`  pnpm nx run ${name}:${descriptor.bundle.target}`);
        try {
          const baseline = await reportBaseline(root, effective);
          if (
            baseline &&
            (!effective.baselineEntry || Object.keys(effective.renames).length)
          ) {
            const historic = historicalInventory(baseline);
            const { renamedFrom, missing } = compareInventories(
              historic,
              inventory,
              effective.renames,
            );
            const previous = historic.get(renamedFrom.get(name) ?? name);
            if (
              previous &&
              (!effective.baselineEntry ||
                previous.entry === effective.baselineEntry)
            ) {
              logger.info(`  Historical entry: ${previous.entry}`);
            } else if (
              !previous &&
              !effective.baselineEntry &&
              !missing.length &&
              effective.onMissingBaseline === 'skip-new'
            ) {
              logger.info(
                '  Historical inventory confirms a new contract (skip-new).',
              );
            } else {
              throw new Error(
                `No matching historical entry for "${name}". Check the baseline inventory, breaking.renames or baselineEntry.`,
              );
            }
          }
        } catch (error) {
          report('baseline unavailable', name, error);
        }
        logger.info(`  pnpm nx run ${name}:${options.breakingTargetName}`);
      } catch (error) {
        report('configuration', name, error);
      }
    }
  } catch (error) {
    report('configuration', 'OpenAPI project graph', error);
  }
  if (!binaries.size) binaries.add(options.breaking.oasdiffBinary);
  for (const binary of binaries) reportOasdiff(root, binary);
}

async function reportBaseline(root: string, options: ResolvedBreakingOptions) {
  if ('baselineFile' in options && options.baselineFile !== undefined) {
    await withFileBaseline(root, options.baselineFile, () => {
      logger.info(`Baseline artifact: ${options.baselineFile}`);
    });
    return undefined;
  }
  const baseline = resolveGitBaseline(root, options.against);
  if (options.baselineEntry) {
    if (!baseline.read(options.baselineEntry)) {
      throw new Error(
        `Missing historical entry "${options.baselineEntry}". Set baselineEntry to a tracked OpenAPI file in ${options.against}.`,
      );
    }
    logger.info(`Historical entry: ${options.baselineEntry}`);
  }
  logger.info(`Git baseline: ${options.against} (${baseline.sha})`);
  return baseline;
}
