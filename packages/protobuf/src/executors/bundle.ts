import type { ExecutorContext } from '@nx/devkit';
import { lstatSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { bundleOutput } from '../devkit/contract';
import { relativePath } from '../generators/locations';
import { contractContext, runBuf, safePath } from './contract';

type BundleOptions = { outputPath?: string };

export default async function bundle(
  options: BundleOptions,
  context: ExecutorContext,
) {
  const { name, root, cwd } = contractContext(context);
  const relative = relativePath(
    options.outputPath ?? `dist/contracts/protobuf/${name}/schema.binpb`,
    'Bundle output',
  );
  const project = context.projectGraph?.nodes[name]?.data;
  const target = context.targetName && project?.targets?.[context.targetName];
  if (
    typeof project?.metadata?.protobufModule === 'string' &&
    target &&
    relative !== bundleOutput(target, `${name}:${context.targetName}`)
  ) {
    throw new Error(
      'Set bundleDirectory in nx.json to change the inferred Protobuf image output.',
    );
  }
  if (
    !relative.endsWith('.binpb') ||
    relative
      .split('/')
      .some((part) => ['.git', '.nx', 'node_modules'].includes(part))
  ) {
    throw new Error(
      'Bundle output must be a .binpb file outside reserved directories.',
    );
  }
  for (const project of Object.values(
    context.projectsConfigurations?.projects ?? {},
  )) {
    const projectRoot = posix.normalize(project.root).replace(/\/$/, '');
    if (
      projectRoot !== '.' &&
      (relative === projectRoot || relative.startsWith(projectRoot + '/'))
    ) {
      throw new Error(
        `Bundle output "${relative}" overlaps project root "${projectRoot}".`,
      );
    }
  }
  const output = safePath(root, relative);
  const current = lstatSync(output, { throwIfNoEntry: false });
  if (current && !current.isFile()) {
    throw new Error(`Bundle output "${relative}" must be a regular file.`);
  }

  const parent = dirname(output);
  mkdirSync(parent, { recursive: true });
  const staging = join(parent, `.${basename(output)}.staging`);
  try {
    mkdirSync(staging, { mode: 0o700 });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
    throw new Error(
      `Bundle staging path already exists at "${staging}". Check for a running bundle before removing stale staging files.`,
      { cause },
    );
  }

  try {
    const image = join(staging, 'schema.binpb');
    if (!runBuf(root, cwd, ['build', '--output', image]))
      return { success: false };
    renameSync(image, output);
    return { success: true };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
