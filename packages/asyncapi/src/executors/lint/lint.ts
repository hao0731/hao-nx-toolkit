import type { PromiseExecutor } from '@nx/devkit';
import { spawn } from 'node:child_process';
import { join, posix } from 'node:path';
import { withStagedDocuments } from '../../tools/parser';
import { resolveAsyncApiTool } from '../../tools/resolve';
import { relativePath } from '../../generators/paths';
import { contractFiles, workspacePath } from '../contract';

const lint: PromiseExecutor<Record<string, never>> = async (_, context) => {
  const { entry, documents, projectRoot, ruleset } = contractFiles(context);
  if (ruleset !== undefined && typeof ruleset !== 'string') {
    throw new Error(
      'metadata.asyncapi.ruleset must be a project-relative path.',
    );
  }
  const config =
    ruleset === undefined
      ? join(__dirname, 'default.spectral.yaml')
      : workspacePath(
          context.root,
          'Spectral config',
          posix.join(projectRoot, relativePath(ruleset, 'ruleset')),
        );
  const spectral = resolveAsyncApiTool(
    context.root,
    '@stoplight/spectral-cli',
  ).bin('spectral');
  const success = await withStagedDocuments(
    documents,
    (root) =>
      new Promise<boolean>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            spectral,
            'lint',
            '--ruleset',
            config,
            '--fail-severity',
            'error',
            '--fail-on-unmatched-globs',
            `./${entry}`,
          ],
          { cwd: root, stdio: 'inherit' },
        );
        child.once('error', reject);
        child.once('close', (code, signal) => {
          if (code !== 0) {
            console.error(
              `Spectral lint failed for "${entry}" (${signal ?? `exit code ${code}`}).`,
            );
          }
          resolve(code === 0);
        });
      }),
  );
  return { success };
};

export default lint;
