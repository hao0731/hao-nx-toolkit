import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { codegenManifest, readCodegenManifest } from '../config/codegen';
import { assertGeneratedOwnership } from '../config/generated-files';
import {
  generatorTool,
  isPinnedGenerator,
  readLocalTemplate,
} from '../config/template';
import { safePath } from '../executors/contract';
import { bufCacheIdentity } from './cache-identity';
import { findLocalGenerator } from './local-generators';

export function loadCodegen(workspace: string, root: string) {
  const filename = posix.join(root, codegenManifest);
  const source = readFileSync(safePath(workspace, filename), 'utf8');
  const settings = readCodegenManifest(source, filename);
  const templatePath = safePath(workspace, posix.join(root, settings.template));
  const templateSource = readFileSync(templatePath, 'utf8');
  const outputPath = posix.join(root, settings.output);
  const output = safePath(workspace, outputPath);
  const template = readLocalTemplate(
    templateSource,
    templatePath,
    settings.output,
  );
  return {
    ...settings,
    source,
    templateSource,
    template,
    cache: template.plugins.every(isPinnedGenerator),
    output,
    outputPath,
  };
}

export function codegenIdentity(workspace: string, root: string) {
  const settings = loadCodegen(workspace, root);
  assertGeneratedOwnership(settings.output);
  const hash = createHash('sha256');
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
