import {
  getOutputsForTargetAndConfiguration,
  readJsonFile,
  type ProjectConfiguration,
  type ProjectGraph,
  type TargetConfiguration,
} from '@nx/devkit';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, posix, sep } from 'node:path';
import {
  normalizeRelativePath,
  resolveOpenApiContract,
  resolveWorkspacePath,
} from '@hao-nx-toolkit/openapi/devkit';
import { parse } from 'yaml';
import { diagnostic } from '../diagnostics/graph';

function parseNativeConfig(source: string, path: string): unknown {
  // yaml throws plain ReferenceError for both invalid alias cases.
  // Match these failures here so other ReferenceErrors still escape.
  try {
    return parse(source);
  } catch (cause) {
    if (cause instanceof ReferenceError) {
      if (
        cause.message.startsWith(
          'Unresolved alias (the anchor must be set before the alias): ',
        )
      ) {
        throw new Error(`${path}: ${cause.message}`, { cause });
      }
      if (
        cause.message ===
        'Excessive alias count indicates a resource exhaustion attack'
      ) {
        throw new Error(
          `${path}: Excessive alias count. Reduce the number of YAML aliases.`,
          { cause },
        );
      }
    }
    throw cause;
  }
}

export interface GeneratedProjectManifest {
  contract: string;
  config: string;
  outputDirectory: string;
  generatedMode: 'committed' | 'ephemeral';
  source: 'bundle' | 'entry';
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function isWithin(path: string, directory: string): boolean {
  const child = path.toLowerCase();
  const base = directory.toLowerCase();
  return base === '.' || child === base || child.startsWith(base + '/');
}

export function assertNoOutputSymlinks(
  workspaceRoot: string,
  path: string,
): void {
  assertNoSymlinks(workspaceRoot, path, 'Go output');
}

function assertNoSymlinks(
  workspaceRoot: string,
  path: string,
  label: string,
): void {
  let current = workspaceRoot;
  for (const folder of path.split('/')) {
    current = join(current, folder);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(
        `${label} "${path}" traverses symbolic link "${current}". Choose a path without symbolic links.`,
      );
    }
  }
}

function effectiveOutputDirectories(
  name: string,
  root: string,
  target: string,
  definition: TargetConfiguration,
): string[] {
  const node = {
    name,
    type: 'lib' as const,
    data: { root, targets: { [target]: definition } },
  };
  return [undefined, ...Object.keys(definition.configurations ?? {})].flatMap(
    (configuration) =>
      getOutputsForTargetAndConfiguration(
        { project: name, target, configuration },
        {},
        node,
      )
        .filter((pattern) => !pattern.startsWith('!'))
        .map((pattern) => {
          // Any wildcard can match files that have not been generated yet.
          // Reserve the literal prefix, including a fully literal output.
          const parts = pattern.split('/');
          const literal: string[] = [];
          for (const part of parts) {
            const unescaped = part.replace(
              /\[([[\]{}()*?])\]|[[\]{}*?]|[+@!]\(/g,
              (token, escaped) => escaped ?? '\0' + token,
            );
            if (unescaped.includes('\0')) break;
            literal.push(unescaped);
          }
          return posix.normalize(literal.join('/') || '.');
        }),
  );
}

export function assertOutputOwnership(
  workspaceRoot: string,
  projectName: string,
  outputDirectory: string,
  projects: Iterable<
    Pick<ProjectConfiguration, 'root' | 'targets' | 'metadata'> & {
      name: string;
    }
  >,
  report = false,
): void {
  for (const { name, root, metadata, targets } of projects) {
    const isGeneratingProject = name === projectName;
    const overlaps = () =>
      new Error(
        `Go output "${outputDirectory}" overlaps project "${name}" at "${root}". Choose a separate output directory.`,
      );
    if (!isGeneratingProject && isWithin(root, outputDirectory))
      throw overlaps();
    if (!isWithin(outputDirectory, root)) continue;

    for (const [protocol, file, code] of [
      ['openapi-go', 'openapi-go.json', 'OPENAPI_GO_GRAPH_MANIFEST'],
      ['asyncapi', 'asyncapi.codegen.json', 'ASYNCAPI_GRAPH_MANIFEST'],
      ['protobuf', 'protobuf.codegen.json', 'PROTOBUF_GRAPH_MANIFEST'],
    ]) {
      if (protocol === 'openapi-go' ? isGeneratingProject : !report) continue;
      const marker = posix.join(root, file);
      const plugin = '@hao-nx-toolkit/' + protocol;
      const reports: unknown = metadata?.contractDiagnostics?.[protocol];
      const failedDiscovery =
        Array.isArray(reports) &&
        reports.some(
          (entry) =>
            entry?.plugin === plugin &&
            entry.file === marker &&
            entry.code === code,
        );
      if (protocol === 'openapi-go') {
        if (!lstatSync(join(workspaceRoot, marker), { throwIfNoEntry: false }))
          continue;
      } else if (
        !failedDiscovery &&
        !(protocol === 'protobuf' && metadata?.protobufCodegen === true) &&
        !(protocol === 'asyncapi' && metadata?.asyncapiCodegen === true) &&
        !Object.values(targets ?? {}).some(
          ({ executor }) => executor === plugin + ':codegen',
        )
      ) {
        continue;
      }

      const directories: { path: string; target?: string }[] = [];
      if (report) {
        for (const [target, definition] of Object.entries(targets ?? {})) {
          if (definition.executor !== plugin + ':codegen') continue;
          for (const path of effectiveOutputDirectories(
            name,
            root,
            target,
            definition,
          )) {
            directories.push({ path, target });
          }
        }
      }
      let owned;
      try {
        const path = resolveWorkspacePath(workspaceRoot, marker, marker);
        const settings = object(
          protocol === 'asyncapi'
            ? readJsonFile(path)
            : JSON.parse(readFileSync(path, 'utf8')),
          marker,
        );
        const output =
          settings.outputDirectory === undefined && protocol === 'asyncapi'
            ? 'generated'
            : settings.outputDirectory;
        owned = posix.join(
          root,
          normalizeRelativePath(output, `${marker} outputDirectory`),
        );
      } catch (error) {
        if (!report && protocol === 'openapi-go') throw error;
        const reason = diagnostic(error, marker, code, name, true);
        throw new Error(
          `Go output "${outputDirectory}" cannot establish ownership in project "${name}" at "${root}". Repair "${marker}". ${reason.message}`,
          { cause: error },
        );
      }
      if (!report) {
        if (isWithin(outputDirectory, owned)) throw overlaps();
        continue;
      }

      directories.unshift({ path: owned });
      const candidate = canonicalLocation(join(workspaceRoot, outputDirectory))
        .split(sep)
        .join('/');
      for (const { path, target } of directories) {
        const directory = canonicalLocation(join(workspaceRoot, path))
          .split(sep)
          .join('/');
        if (!isWithin(candidate, directory) && !isWithin(directory, candidate))
          continue;
        const declaration = target ? ` for "${name}:${target}"` : '';
        throw new Error(
          `Go output "${outputDirectory}" overlaps reserved output "${path}" from "${marker}"${declaration}. Fix the generation settings or choose a separate Go output directory.`,
        );
      }
    }
  }
}

// Resolve aliases in existing ancestors even when the bundle is not built yet.
function canonicalLocation(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path)
      throw error;
    return join(canonicalLocation(parent), basename(path));
  }
}

const bundleExecutor = '@hao-nx-toolkit/openapi:bundle';

function peerBundleOutputs(
  task: string,
  root: string,
  target: TargetConfiguration,
): string[] {
  const uncertain = () =>
    new Error(
      `Cannot establish bundle output ownership for "${task}". Declare concrete workspace-relative files in outputs.`,
    );
  if (!Array.isArray(target.outputs)) throw uncertain();

  // Explicitly empty outputs reserve nothing. Unresolved tokens and wildcard
  // patterns could overlap generated paths that do not yet exist.
  return target.outputs.map((declaration) => {
    const anchored = /^(\{workspaceRoot\}|\{projectRoot\})\/(.+)$/.exec(
      declaration,
    );
    if (!anchored) throw uncertain();
    const [, anchor, pattern] = anchored;
    const projectRelative = anchor === '{projectRoot}';
    const globSyntax = /[[\]{}()*?\\]/;
    const escapedCharacter = /\[([[\]{}()*?])\]/g;
    if (
      (projectRelative && globSyntax.test(root)) ||
      pattern.startsWith('!') ||
      globSyntax.test(pattern.replace(escapedCharacter, ''))
    ) {
      throw uncertain();
    }
    const file = normalizeRelativePath(
      pattern.replace(escapedCharacter, '$1'),
      `${task} bundle output`,
    );
    return projectRelative ? posix.join(root, file) : file;
  });
}

export function assertNoBundleOutputOverlap(
  workspaceRoot: string,
  outputDirectory: string,
  graph: ProjectGraph,
  {
    scaffoldFiles = [],
    reportForContract,
  }: { scaffoldFiles?: readonly string[]; reportForContract?: string } = {},
): void {
  const locations = [
    {
      label: 'Go output directory',
      path: outputDirectory,
      repair: 'Go output directory',
    },
    ...scaffoldFiles.map((path) => ({
      label: 'Go scaffold file',
      path,
      repair: 'Go project directory',
    })),
  ].map((location) => ({
    ...location,
    absolute: canonicalLocation(
      join(workspaceRoot, location.path),
    ).toLowerCase(),
  }));
  for (const [name, { data }] of Object.entries(graph.nodes)) {
    const targets = Object.entries(data.targets ?? {}).filter(
      ([, { executor }]) => executor === bundleExecutor,
    );
    if (!targets.length) continue;

    let bundle;
    try {
      ({ bundle } = resolveOpenApiContract(graph, name));
    } catch (error) {
      if (
        reportForContract === undefined ||
        name === reportForContract ||
        !(error instanceof Error) ||
        error.constructor !== Error
      ) {
        throw error;
      }
      for (const [target, config] of targets) {
        const task = `${name}:${target}`;
        for (const output of peerBundleOutputs(task, data.root, config))
          assertDisjoint(task, output);
      }
      continue;
    }

    assertDisjoint(`${name}:${bundle.target}`, bundle.output);
  }

  function assertDisjoint(task: string, output: string) {
    const bundle = canonicalLocation(
      resolveWorkspacePath(workspaceRoot, output, `${task} bundle output`),
    ).toLowerCase();
    const collision = locations.find(
      ({ absolute }) =>
        bundle === absolute ||
        bundle.startsWith(absolute + sep) ||
        absolute.startsWith(bundle + sep),
    );
    if (collision) {
      throw new Error(
        `${collision.label} "${collision.path}" overlaps the contract bundle "${output}" for "${task}". Choose a separate ${collision.repair} or bundle output path.`,
      );
    }
  }
}

function resolveTemplatePath(
  value: unknown,
  projectRoot: string,
  label: string,
) {
  const pathLabel = `${label} local path`;
  if (typeof value !== 'string') {
    return normalizeRelativePath(value, pathLabel);
  }
  let directory = projectRoot;
  let file = value.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
  while (file.startsWith('../')) {
    if (directory === '.') {
      throw new Error(`${label} must reference a file inside the workspace.`);
    }
    directory = posix.dirname(directory);
    file = file.slice(3).replace(/^(?:\.\/)+/, '');
  }
  return posix.join(directory, normalizeRelativePath(file, pathLabel));
}

export function readGeneratedProject(
  workspaceRoot: string,
  projectRoot: string,
) {
  const projectDirectory =
    projectRoot === '.'
      ? workspaceRoot
      : resolveWorkspacePath(
          workspaceRoot,
          projectRoot,
          'Generated project root',
        );
  const manifestFile = posix.join(projectRoot, 'openapi-go.json');
  const manifestLabel = `"${manifestFile}"`;
  const raw = object(
    JSON.parse(
      readFileSync(
        resolveWorkspacePath(
          projectDirectory,
          'openapi-go.json',
          manifestLabel,
        ),
        'utf8',
      ),
    ),
    manifestLabel,
  );
  const { contract, generatedMode } = raw;
  if (typeof contract !== 'string' || !contract.trim()) {
    throw new Error(
      `${manifestLabel} requires a nonblank contract project name.`,
    );
  }
  if (generatedMode !== 'committed' && generatedMode !== 'ephemeral') {
    throw new Error(
      `${manifestLabel} generatedMode must be committed or ephemeral.`,
    );
  }
  const source = raw.source === undefined ? 'bundle' : raw.source;
  if (source !== 'bundle' && source !== 'entry') {
    throw new Error(`${manifestLabel} source must be bundle or entry.`);
  }
  const manifest: GeneratedProjectManifest = {
    source,
    contract,
    generatedMode,
    config: normalizeRelativePath(raw.config, `${manifestLabel} config`),
    outputDirectory: normalizeRelativePath(
      raw.outputDirectory,
      `${manifestLabel} outputDirectory`,
    ),
  };
  const config = posix.join(projectRoot, manifest.config);
  const outputDirectory = posix.join(projectRoot, manifest.outputDirectory);
  if (
    outputDirectory
      .split('/')
      .some((part) => /^\.(?:git|openapi-go-.*)$|^node_modules$/i.test(part)) ||
    [
      'project.json',
      'package.json',
      '.gitignore',
      'openapi-go.json',
      manifest.config,
    ].some((file) => isWithin(file, manifest.outputDirectory))
  ) {
    throw new Error(
      `"${manifestFile}" outputDirectory overlaps project configuration or a reserved directory. Choose a dedicated output path.`,
    );
  }
  const configLabel = `"${config}"`;
  const nativeConfig = object(
    parseNativeConfig(
      readFileSync(
        resolveWorkspacePath(projectDirectory, manifest.config, configLabel),
        'utf8',
      ),
      configLabel,
    ),
    configLabel,
  );
  const output = normalizeRelativePath(
    nativeConfig.output,
    `"${config}" output`,
  );
  if (
    !output.startsWith(manifest.outputDirectory + '/') ||
    !output.endsWith('.go')
  ) {
    throw new Error(
      `"${config}" output must be a .go file inside "${manifest.outputDirectory}".`,
    );
  }
  const outputOptions =
    nativeConfig['output-options'] === undefined
      ? {}
      : object(nativeConfig['output-options'], `"${config}" output-options`);
  if (outputOptions.overlay !== undefined) {
    throw new Error(
      `"${config}" cannot apply an overlay to the contract bundle. Apply the overlay before bundling to keep a single generation source.`,
    );
  }
  const remoteRefs = nativeConfig['allow-remote-refs-from'];
  if (
    remoteRefs !== undefined &&
    (!Array.isArray(remoteRefs) || remoteRefs.length > 0)
  ) {
    throw new Error(
      `"${config}" cannot allow remote references. Generate from a self-contained contract bundle.`,
    );
  }
  const templateFiles: string[] = [];
  if (outputOptions['user-templates'] !== undefined) {
    const templates = object(
      outputOptions['user-templates'],
      `"${config}" user-templates`,
    );
    const resolved = Object.entries(templates).map(([name, value]) => {
      const label = `"${config}" template "${name}"`;
      if (typeof value === 'string' && value.includes('\n'))
        return [name, value];
      const path = resolveTemplatePath(value, projectRoot, label);
      if (isWithin(path, outputDirectory)) {
        throw new Error(
          `${label} must be a local file outside the Go output directory.`,
        );
      }
      assertNoSymlinks(workspaceRoot, path, label);
      const absolute = resolveWorkspacePath(workspaceRoot, path, label);
      if (!lstatSync(absolute, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(
          `${label} does not exist as a local file at "${path}".`,
        );
      }
      templateFiles.push(path);
      return [name, absolute];
    });
    nativeConfig['output-options'] = {
      ...outputOptions,
      'user-templates': Object.fromEntries(resolved),
    };
  }
  return {
    manifest,
    config,
    outputDirectory,
    outputFile: posix.join(projectRoot, output),
    projectDirectory,
    nativeConfig,
    templateFiles,
  };
}
