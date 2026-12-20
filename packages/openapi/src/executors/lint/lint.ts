import type { PromiseExecutor } from '@nx/devkit';
import {
  parseOpenApiContractMetadata,
  resolveWorkspacePath,
} from '../../config';
import { runRedocly } from '../../tools/redocly';

import type { LintExecutorSchema } from './schema';

const lint: PromiseExecutor<LintExecutorSchema> = async (
  { format },
  context,
) => {
  const name = context.projectName;
  const project = name && context.projectsConfigurations.projects[name];
  if (!project) {
    throw new Error('OpenAPI lint requires a project with metadata.openapi.');
  }

  const source = `Project "${name}"`;
  const cwd =
    project.root === '.'
      ? context.root
      : resolveWorkspacePath(context.root, project.root, `${source} root`);
  const { entry, redoclyConfig } = parseOpenApiContractMetadata(
    project.metadata?.['openapi'],
    source,
  );
  const args = [
    'lint',
    resolveWorkspacePath(cwd, entry, `${source} entry`),
    '--config',
    resolveWorkspacePath(cwd, redoclyConfig, `${source} Redocly config`),
  ];
  if (format !== undefined) args.push('--format', format);
  const result = await runRedocly(context.root, cwd, args);
  if (result.code !== 0) {
    const status = result.signal
      ? `signal ${result.signal}`
      : `exit code ${result.code}`;
    console.error(`Redocly lint failed for ${source} (${status}).`);
  }
  return { success: result.code === 0 };
};

export default lint;
