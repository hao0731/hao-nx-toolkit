import { getProjects, logger, readJson, type Tree } from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join, posix, resolve } from 'node:path';
import { overlaps, readCodegenManifest } from '../../config/codegen';
import { assertGeneratedOwnership } from '../../config/generated-files';
import { readBufWorkspace } from '../../config/workspace';
import { safePath } from '../../executors/contract';
import { validateSources } from '../adopt/adopt';
import { parseYamlConfig } from '../../config/yaml';
import { readBufVersion } from '../../tools/buf';

function report(label: string, check: () => string): void {
  try {
    logger.info(`${label}: ${check()}`);
  } catch (error) {
    logger.warn(
      `${label}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function version(root: string, executable: string, args: string[]): string {
  return execFileSync(executable, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function templateTools(tree: Tree, root: string): string[] {
  const manifest = readJson(tree, posix.join(root, 'protobuf.codegen.json'));
  const config = manifest.config;
  if (
    typeof config !== 'string' ||
    !config ||
    config.includes('\\') ||
    posix.isAbsolute(config) ||
    config.split('/').includes('..') ||
    config.includes(':')
  )
    throw new Error(
      'Use a buf.gen.yaml path relative to the generated project.',
    );
  const path = posix.join(root, config);
  const source = tree.read(path, 'utf8');
  if (!source) throw new Error(`Missing ${path}.`);
  const template = parseYamlConfig(source, path);
  if (template.version !== 'v2' || !Array.isArray(template.plugins)) {
    throw new Error(`Expected a Buf v2 template with plugins in ${path}.`);
  }
  const tools = new Set<string>();
  for (const plugin of template.plugins) {
    if (!plugin || typeof plugin !== 'object')
      throw new Error(`Invalid plugin in ${path}.`);
    if ('remote' in plugin)
      throw new Error(`Replace remote plugins in ${path} with local tools.`);
    const local = Array.isArray(plugin.local) ? plugin.local[0] : plugin.local;
    if (local === 'protoc-gen-go' || local === 'protoc-gen-go-grpc') {
      tools.add('go');
      tools.add(local);
    }
    if (local === 'protoc-gen-grpc-java') {
      tools.add('javac');
      tools.add(local);
    }
    if (plugin.protoc_builtin === 'java') {
      tools.add('protoc');
      tools.add('javac');
    }
  }
  return [...tools];
}

function findGrpcJava(root: string): string {
  const windows = process.platform === 'win32';
  const program = 'protoc-gen-grpc-java' + (windows ? '.exe' : '');
  for (const directory of (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)) {
    const path = join(resolve(root, directory), program);
    try {
      accessSync(path, windows ? constants.F_OK : constants.X_OK);
      return `found at ${path} (verify version against the pinned distribution)`;
    } catch {
      // Continue checking the remaining PATH entries.
    }
  }
  throw new Error(
    `${program} is missing from PATH. Install protoc-gen-grpc-java 1.81.0.`,
  );
}

export default function doctor(tree: Tree): void {
  report('Buf', () => readBufVersion(tree.root));
  report('Git', () => version(tree.root, 'git', ['--version']));
  const tools = new Set<string>();
  const projects = getProjects(tree);
  for (const [name, project] of projects) {
    if (project.metadata?.protobuf !== undefined) {
      report(name, () => {
        if (project.metadata?.protobuf?.config !== 'buf.yaml') {
          throw new Error('Set metadata.protobuf.config to "buf.yaml".');
        }
        const config = posix.join(project.root, 'buf.yaml');
        safePath(tree.root, config);
        const source = tree.read(config, 'utf8');
        if (!source) throw new Error(`Missing ${config}.`);
        const { modulePath, hasDependencies } = readBufWorkspace(
          source,
          config,
        );
        if (hasDependencies) {
          const lock = posix.join(project.root, 'buf.lock');
          safePath(tree.root, lock);
          if (!tree.isFile(lock))
            throw new Error(
              `Missing ${lock}. Run buf dep update and review the lockfile.`,
            );
          return 'Buf v2 config and lock present. Run lint and bundle to check registry imports.';
        }
        validateSources(tree, project.root, modulePath, false);
        return 'Buf v2 contract imports compile.';
      });
    }
    if (!tree.exists(posix.join(project.root, 'protobuf.codegen.json')))
      continue;
    report(name, () => {
      templateTools(tree, project.root).forEach((tool) => tools.add(tool));
      const manifest = posix.join(project.root, 'protobuf.codegen.json');
      const source = tree.read(manifest, 'utf8');
      const config = readCodegenManifest(source ?? '', manifest);
      const outputPath = posix.join(project.root, config.output);
      for (const [otherName, other] of projects) {
        if (
          otherName !== name &&
          other.root !== '.' &&
          overlaps(outputPath, other.root)
        ) {
          throw new Error(
            `Protobuf output "${outputPath}" overlaps project root "${other.root}".`,
          );
        }
      }
      assertGeneratedOwnership(safePath(tree.root, outputPath));
      return 'Buf v2 generation template uses local plugins and owns its output.';
    });
  }
  for (const tool of tools) {
    // grpc-java implements the protoc plugin protocol and has no version flag.
    report(tool, () =>
      tool === 'protoc-gen-grpc-java'
        ? findGrpcJava(tree.root)
        : version(tree.root, tool, [tool === 'go' ? 'version' : '--version']),
    );
  }
}
