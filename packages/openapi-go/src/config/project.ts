import type { ProjectGraph } from '@nx/devkit';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, posix, sep } from 'node:path';
import {
  normalizeRelativePath,
  resolveOpenApiContract,
  resolveWorkspacePath,
} from '@hao-nx-toolkit/openapi/devkit';
import { parse } from 'yaml';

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

export function assertOutputOwnership(
  workspaceRoot: string,
  projectName: string,
  outputDirectory: string,
  projects: Iterable<{ name: string; root: string }>,
): void {
  for (const { name, root } of projects) {
    if (name === projectName) continue;
    const overlaps = () =>
      new Error(
        `Go output "${outputDirectory}" overlaps project "${name}" at "${root}". Choose a separate output directory.`,
      );
    if (isWithin(root, outputDirectory)) throw overlaps();
    if (!isWithin(outputDirectory, root)) continue;
    const marker = posix.join(root, 'openapi-go.json');
    if (!lstatSync(join(workspaceRoot, marker), { throwIfNoEntry: false }))
      continue;
    const settings = object(
      JSON.parse(
        readFileSync(
          resolveWorkspacePath(workspaceRoot, marker, marker),
          'utf8',
        ),
      ),
      marker,
    );
    const owned = posix.join(
      root,
      normalizeRelativePath(
        settings.outputDirectory,
        `${marker} outputDirectory`,
      ),
    );
    if (isWithin(outputDirectory, owned)) throw overlaps();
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

export function assertNoBundleOutputOverlap(
  workspaceRoot: string,
  outputDirectory: string,
  graph: ProjectGraph,
  scaffoldFiles: readonly string[] = [],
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
    if (
      !Object.values(data.targets ?? {}).some(
        ({ executor }) => executor === '@hao-nx-toolkit/openapi:bundle',
      )
    )
      continue;

    const {
      bundle: { target, output },
    } = resolveOpenApiContract(graph, name);
    const task = `${name}:${target}`;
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
