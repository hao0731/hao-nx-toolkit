import { workspaceRoot, type CustomHasher } from '@nx/devkit';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { collectRulesets } from '../config/rulesets';
import { readContractDocuments, readWorkspaceFile } from '../config/files';
import { parseAsyncApiContractMetadata } from '../config/metadata';

const hashContract: CustomHasher = async (task, context) => {
  const name = task.target.project;
  const project = context.projectGraph.nodes[name].data;
  const metadata = parseAsyncApiContractMetadata(
    project.metadata?.asyncapi,
    name,
  );
  const files = readContractDocuments(workspaceRoot, project.root, metadata);
  const target = project.targets?.[task.target.target];
  if (
    metadata.ruleset &&
    target?.executor === '@hao-nx-toolkit/asyncapi:lint'
  ) {
    const { documents, complete } = collectRulesets(
      posix.join(project.root, metadata.ruleset),
      (file) => readWorkspaceFile(workspaceRoot, file),
    );
    if (!complete && target.cache) {
      throw new Error(
        'Disable caching for this Spectral ruleset because some dependencies cannot be tracked.',
      );
    }
    for (const [path, contents] of documents) files.set(path, contents);
  }
  const base = await context.hasher.hashTask(
    task,
    context.taskGraph,
    process.env,
  );
  const hash = createHash('sha256').update(base.value);
  for (const [path, contents] of files) {
    hash.update(JSON.stringify([path, contents]));
  }
  return { ...base, value: hash.digest('hex') };
};

export default hashContract;
