import type { PromiseExecutor } from '@nx/devkit';
import { resolveGitBaseline } from '../../baseline';
import {
  compareInventories,
  currentInventory,
  historicalInventory,
} from '../../baseline/inventory';
import { parseBreakingOptions } from '../../config';
import { readOpenApiPluginOptions } from '../../devkit';
import type { CheckDeletionsExecutorSchema } from './schema';

const checkDeletions: PromiseExecutor<CheckDeletionsExecutorSchema> = async (
  cliOptions,
  { root, projectGraph, nxJsonConfiguration },
) => {
  try {
    const workspace = readOpenApiPluginOptions(nxJsonConfiguration).breaking;
    const cli = parseBreakingOptions(cliOptions, 'check-deletions options');
    const against = cli.against ?? workspace.against ?? 'origin/main';
    const renames = cli.renames ?? workspace.renames ?? {};
    const snapshot = resolveGitBaseline(root, against);
    const { missing } = compareInventories(
      historicalInventory(snapshot),
      currentInventory(projectGraph),
      renames,
    );
    if (missing.length) {
      console.error(
        `OpenAPI contracts removed or no longer managed since "${against}" (${snapshot.sha}): ${missing.map((name) => JSON.stringify(name)).join(', ')}. Restore the contracts or declare breaking.renames for verified renames.`,
      );
      return { success: false };
    }
    console.log(
      `All OpenAPI contracts from "${against}" (${snapshot.sha}) are accounted for.`,
    );
    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`OpenAPI check-deletions failed. ${message}`);
    return { success: false };
  }
};

export default checkDeletions;
