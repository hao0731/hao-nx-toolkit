import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { codegenManifest, readCodegenManifest } from '../config/codegen';
import { assertGeneratedOwnership } from '../config/generated-files';
import {
  executableFromPath,
  generatorTool,
  isPinnedGenerator,
  readLocalTemplate,
} from '../config/template';
import { safePath } from '../executors/contract';
import { bufCacheIdentity } from './cache-identity';
import { findLocalGenerator } from './local-generators';

export function loadCodegen(
  workspace: string,
  root: string,
  read = (file: string) => readFileSync(safePath(workspace, file), 'utf8'),
  defaultRuntime?: ReturnType<typeof import('../config/codegen').readRuntime>,
  isDirectory: (path: string, relative: string) => boolean | undefined = (
    path,
  ) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory(),
) {
  const filename = posix.join(root, codegenManifest);
  const source = read(filename);
  const settings = readCodegenManifest(source, filename, root);
  const runtime = settings.runtime ??
    defaultRuntime ?? { type: 'local' as const };
  if (runtime.type === 'docker' && settings.workingDirectory !== undefined) {
    throw new Error(
      `${filename} Docker runtime uses /work and does not accept workingDirectory.`,
    );
  }
  const templatePath = posix.join(root, settings.template);
  const templateSource = read(templatePath);
  const { outputPath } = settings;
  const output = safePath(workspace, outputPath);
  const cwd =
    settings.workingDirectory === undefined
      ? undefined
      : safePath(workspace, settings.workingDirectory);
  if (
    cwd !== undefined &&
    settings.workingDirectory !== undefined &&
    !isDirectory(cwd, settings.workingDirectory)
  ) {
    throw new Error(
      `${filename} workingDirectory must be an existing workspace directory.`,
    );
  }
  const template = readLocalTemplate(
    templateSource,
    templatePath,
    settings.output,
  );
  if (
    runtime.type === 'docker' &&
    template.plugins.some(
      (plugin) =>
        !('protoc_builtin' in plugin) &&
        /^docker(?:\.exe)?$/i.test(win32.basename(plugin.local[0])),
    )
  ) {
    throw new Error(
      `${filename} cannot run a nested Docker command in the Docker runtime.`,
    );
  }
  if (
    runtime.type === 'local' &&
    cwd === undefined &&
    template.plugins.some((plugin) => {
      const path =
        'protoc_builtin' in plugin ? plugin.protoc_path : plugin.local[0];
      const executable = Array.isArray(path) ? path[0] : path;
      return (
        executable !== undefined &&
        !executableFromPath(executable) &&
        !posix.isAbsolute(executable) &&
        !win32.isAbsolute(executable)
      );
    })
  ) {
    throw new Error(
      `${filename} requires workingDirectory for a relative generator path.`,
    );
  }
  return {
    ...settings,
    runtime,
    cwd,
    templateFile: settings.template,
    source,
    templateSource,
    template,
    cache:
      runtime.type === 'local' &&
      cwd === undefined &&
      template.plugins.every(isPinnedGenerator),
    output,
  };
}

export function codegenIdentity(workspace: string, root: string) {
  const settings = loadCodegen(workspace, root);
  assertGeneratedOwnership(settings.output);
  const hash = createHash('sha256');
  hash.update('protobuf-codegen-native-v1');
  hash.update(bufCacheIdentity(workspace, root));
  hash.update(settings.source);
  hash.update(settings.templateSource);
  for (const plugin of settings.template.plugins) {
    const executable = findLocalGenerator(workspace, generatorTool(plugin));
    hash.update(executable);
    hash.update(readFileSync(executable));
  }
  return hash.digest('hex');
}
