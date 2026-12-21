import type { ExecutorContext } from '@nx/devkit';
import { contractContext, runBuf } from './contract';

export default async function lint(_options: object, context: ExecutorContext) {
  const { root, cwd } = contractContext(context);
  return { success: runBuf(root, cwd, ['lint']) };
}
