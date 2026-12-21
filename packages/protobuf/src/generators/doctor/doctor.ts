import { getProjects, logger, readNxJson, type Tree } from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join, posix, resolve } from 'node:path';
import { workspaceCodegenRuntime } from '../../config/plugin';
import { overlaps } from '../../config/codegen';
import { assertGeneratedOwnership } from '../../config/generated-files';
import { readBufWorkspace } from '../../config/workspace';
import { safePath } from '../../executors/contract';
import { validateSources } from '../adopt/adopt';
import { generatorTool, isPinnedGenerator } from '../../config/template';
import { loadCodegen } from '../../tools/codegen-identity';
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
      const settings = loadCodegen(
        tree.root,
        project.root,
        (file) => {
          safePath(tree.root, file);
          const source = tree.read(file, 'utf8');
          if (source === null) throw new Error(`Missing ${file}.`);
          return source;
        },
        workspaceCodegenRuntime(
          readNxJson(tree) ?? {},
          project.root,
          ['project.json', 'package.json'].filter((file) =>
            tree.isFile(posix.join(project.root, file)),
          ),
        ),
      );
      const { outputPath, runtime } = settings;
      const custom = new Set<string>();
      for (const plugin of settings.template.plugins) {
        const entry = generatorTool(plugin);
        if ('protoc_builtin' in plugin || entry === 'protoc-gen-grpc-java') {
          tools.add('javac');
        }
        if (runtime.type === 'docker') {
          custom.add(`${entry}: container tool not verified`);
        } else if (isPinnedGenerator(plugin)) {
          tools.add(entry);
          if (entry === 'protoc-gen-go' || entry === 'protoc-gen-go-grpc') {
            tools.add('go');
          }
        } else {
          custom.add(`${entry}: custom tool not verified`);
        }
      }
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
      return [
        runtime.type === 'docker'
          ? `runtime docker image ${runtime.image} (not probed)`
          : 'runtime local',
        `working directory "${runtime.type === 'docker' ? '/work' : (settings.workingDirectory ?? '(temporary)')}"`,
        `template "${settings.templateFile}"`,
        `output "${outputPath}"`,
        settings.cache
          ? 'cache enabled'
          : runtime.type === 'docker'
            ? 'cache disabled for Docker runtime'
            : 'cache disabled for custom commands or working directory',
        ...custom,
      ].join(', ');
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
