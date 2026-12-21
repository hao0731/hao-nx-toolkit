import { getProjects, logger, readNxJson, type Tree } from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, extname, resolve, posix } from 'node:path';
import { workspaceCodegenRuntime } from '../../config/plugin';
import { overlaps } from '../../config/codegen';
import { assertGeneratedOwnership } from '../../config/generated-files';
import { readBufWorkspace } from '../../config/workspace';
import { safePath } from '../../executors/contract';
import { validateSources } from '../adopt/adopt';
import { generatorTool, isPinnedGenerator } from '../../config/template';
import {
  checkLocalGenerator,
  findLocalGenerator,
} from '../../tools/local-generators';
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

function customToolAvailable(cwd: string, entry: string): boolean {
  const windows = process.platform === 'win32';
  const paths = /[\\/]/.test(entry)
    ? [resolve(cwd, entry)]
    : (process.env.PATH ?? '')
        .split(delimiter)
        .filter(Boolean)
        .map((directory) => resolve(cwd, directory, entry));
  const extensions = windows
    ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : [];
  return paths.some((file) =>
    [
      file,
      ...(extname(file) ? [] : extensions.map((extension) => file + extension)),
    ].some((candidate) => {
      try {
        accessSync(candidate, windows ? constants.F_OK : constants.X_OK);
        return statSync(candidate).isFile();
      } catch {
        return false;
      }
    }),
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
      const diagnostics = new Set<string>();
      const pinned = new Set<string>();
      for (const plugin of settings.template.plugins) {
        const protoc =
          'protoc_builtin' in plugin ? plugin.protoc_path : undefined;
        const entry = Array.isArray(protoc)
          ? protoc[0]
          : (protoc ?? generatorTool(plugin));
        if ('protoc_builtin' in plugin || entry === 'protoc-gen-grpc-java') {
          tools.add('javac');
        }
        if (runtime.type === 'docker') {
          diagnostics.add(`${entry}: container tool not verified`);
        } else if (isPinnedGenerator(plugin)) {
          pinned.add(entry);
          if (entry === 'protoc-gen-go' || entry === 'protoc-gen-go-grpc') {
            tools.add('go');
          }
        } else {
          const status = customToolAvailable(settings.cwd ?? tree.root, entry)
            ? 'custom tool not verified'
            : 'unavailable (custom tool not verified)';
          diagnostics.add(`${entry}: ${status}`);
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
      for (const entry of pinned) {
        report(`${name} ${entry}`, () => {
          const cwd =
            entry === 'protoc' ? tree.root : (settings.cwd ?? tree.root);
          const executable = findLocalGenerator(cwd, entry);
          const actual = checkLocalGenerator(entry, executable, cwd);
          return (
            actual ??
            `found at ${executable} (verify version against the pinned distribution)`
          );
        });
      }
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
        ...diagnostics,
      ].join(', ');
    });
  }
  for (const tool of tools) {
    report(tool, () =>
      version(tree.root, tool, [tool === 'go' ? 'version' : '--version']),
    );
  }
}
