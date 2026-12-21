import type { ExecutorContext } from '@nx/devkit';
import { contractContext, runBuf } from './contract';

export async function formatCheck(_options: object, context: ExecutorContext) {
  const { root, cwd } = contractContext(context);
  return { success: runBuf(root, cwd, ['format', '--diff', '--exit-code']) };
}

export default async function format(
  _options: object,
  context: ExecutorContext,
) {
  const { root, cwd } = contractContext(context);
  return { success: runBuf(root, cwd, ['format', '-w']) };
}
