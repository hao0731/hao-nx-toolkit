import type { ExecutorContext } from '@nx/devkit';
import {
  mkdirSync,
  renameSync,
  rmSync,
  lstatSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  assertGeneratedOwnership,
  generatedFiles,
  isGoGenerated,
  ownershipFile,
} from '../config/generated-files';
import { resolveProtobufContract } from '../devkit/contract';
import { loadCodegen } from '../tools/codegen-identity';
import {
  checkLocalGenerator,
  findLocalGenerator,
} from '../tools/local-generators';
import { runBuf, safePath } from './contract';

export default async function codegen(
  _options: object,
  context: ExecutorContext,
) {
  const { root, projectName, projectGraph } = context;
  const project = projectName && projectGraph?.nodes[projectName]?.data;
  if (!project || !projectGraph)
    throw new Error('Select a Protobuf generated project.');
  const settings = loadCodegen(root, project.root);
  const contract = resolveProtobufContract(projectGraph, settings.contract);
  const image = safePath(root, contract.bundle.output);
  const output = settings.output;
  assertGeneratedOwnership(output);
  const plugins = settings.template.plugins.map((plugin) => {
    const local = findLocalGenerator(root, plugin.local);
    checkLocalGenerator(plugin.local, local, root);
    return { ...plugin, local };
  });
  mkdirSync(dirname(output), { recursive: true });
  const staging = output + '.protobuf-staging';
  try {
    mkdirSync(staging, { mode: 0o700 });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
    throw new Error(
      `Generation already holds "${staging}". Check for a running generation before removing stale staging files.`,
      { cause },
    );
  }
  const previous = join(staging, 'previous');
  let preserveStaging = false;
  try {
    const work = join(staging, 'work');
    mkdirSync(work);
    const template = join(staging, 'buf.gen.yaml');
    writeFileSync(template, JSON.stringify({ ...settings.template, plugins }));
    if (!runBuf(root, work, ['generate', image, '--template', template]))
      return { success: false };
    const candidate = join(
      work,
      ...settings.outputPath.slice(project.root.length + 1).split('/'),
    );
    const files = generatedFiles(candidate);
    if (
      !files.length ||
      files.some((file) => !isGoGenerated(candidate, file))
    ) {
      throw new Error(
        'Expected Go Protobuf generated files from the local plugins.',
      );
    }
    writeFileSync(
      join(candidate, ownershipFile),
      JSON.stringify({ files }, null, 2) + '\n',
      { flag: 'wx' },
    );
    assertGeneratedOwnership(output);
    const exists = lstatSync(output, { throwIfNoEntry: false }) !== undefined;
    if (exists) renameSync(output, previous);
    try {
      renameSync(candidate, output);
    } catch (cause) {
      if (exists) {
        preserveStaging = true;
        renameSync(previous, output);
        preserveStaging = false;
      }
      throw cause;
    }
    return { success: true };
  } finally {
    if (!preserveStaging) rmSync(staging, { recursive: true, force: true });
  }
}
