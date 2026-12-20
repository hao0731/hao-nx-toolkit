import type { PromiseExecutor } from '@nx/devkit';
import { join } from 'node:path';
import { validateDocument, withStagedDocuments } from '../../tools/parser';
import { contractFiles } from '../contract';

const validate: PromiseExecutor<Record<string, never>> = async (_, context) => {
  const { entry, documents } = contractFiles(context);
  await withStagedDocuments(documents, (root) =>
    validateDocument(
      context.root,
      entry,
      documents.get(entry),
      join(root, entry),
    ),
  );
  return { success: true };
};

export default validate;
