import type { Tree } from '@nx/devkit';
import { join } from 'node:path';
import { collectLocalDocuments } from '../../config/sources';
import { validateDocument, withStagedDocuments } from '../../tools/parser';
import { checkLocation } from '../paths';

export async function validateAdoption(
  tree: Tree,
  entry: string,
): Promise<void> {
  const documents = collectLocalDocuments(entry, (path) => {
    checkLocation(tree, path);
    return tree.read(path, 'utf8');
  });
  await withStagedDocuments(documents, (root) =>
    validateDocument(tree.root, entry, documents.get(entry), join(root, entry)),
  );
}
