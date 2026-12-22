import {
  readJsonFile,
  type NxJsonConfiguration,
  type ProjectConfiguration,
  type ProjectGraph,
} from '@nx/devkit';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, posix, relative, sep } from 'node:path';
import { minimatch } from 'minimatch';
import { resolveOpenApiContract } from '../devkit';
import { openApiBundleExecutor } from '../devkit/contract';
import { additionalInputFilesets } from './contract-sources';
import {
  assertBundleOutputPath,
  normalizeRelativePath,
  resolveWorkspacePath,
} from './paths';
import { declaredOutputLocation } from './nx-output';

function canonicalLocation(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) {
      throw error;
    }
    return join(canonicalLocation(parent), basename(path));
  }
}

function pathsOverlap(first: string, second: string): boolean {
  // Account for case-insensitive filesystems.
  const a = first.toLowerCase();
  const b = second.toLowerCase();
  return a === b || a.startsWith(b + sep) || b.startsWith(a + sep);
}

interface BundleLocation {
  owner: string;
  task: string;
  output: string;
  path: string;
}

export function bundleLocations(
  workspaceRoot: string,
  projects: Record<string, ProjectConfiguration>,
  onError?: (owner: string, cause: unknown) => void,
): BundleLocation[] {
  const graph: ProjectGraph = {
    nodes: Object.fromEntries(
      Object.entries(projects)
        .filter(([, data]) =>
          Object.values(data.targets ?? {}).some(
            ({ executor }) => executor === openApiBundleExecutor,
          ),
        )
        .map(([name, data]) => [name, { name, type: 'lib', data }]),
    ),
    dependencies: {},
  };
  const bundles: BundleLocation[] = [];
  const workspaceExists = existsSync(workspaceRoot);
  for (const [name, { data }] of Object.entries(graph.nodes)) {
    let location: BundleLocation;
    try {
      const {
        bundle: { target, output },
      } = resolveOpenApiContract(graph, name);
      const task = `${name}:${target}`;
      assertBundleOutputPath(output, `${task} bundle output`);
      // An Nx generator can receive a workspace tree with a virtual root.
      const path = canonicalLocation(
        workspaceExists
          ? resolveWorkspacePath(workspaceRoot, output, `${task} bundle output`)
          : join(workspaceRoot, output),
      );
      location = { owner: name, task, output, path };
    } catch (cause) {
      if (!onError) throw cause;
      onError(name, cause);
      // An invalid bundle target can still declare concrete Nx cache outputs.
      for (const [target, config] of Object.entries(data.targets ?? {})) {
        if (config.executor !== openApiBundleExecutor) continue;
        const task = `${name}:${target}`;
        for (const declaration of config.outputs ?? []) {
          const output = declaredOutputLocation(declaration, data.root, config);
          if (!output) continue;
          let path: string;
          try {
            path = canonicalLocation(join(workspaceRoot, output));
          } catch (cause) {
            onError(name, cause);
            continue;
          }
          addLocation({ owner: name, task, output, path });
        }
      }
      continue;
    }
    addLocation(location);
  }

  function addLocation(location: BundleLocation) {
    for (const other of bundles) {
      if (
        other.task === location.task ||
        !pathsOverlap(other.path, location.path)
      )
        continue;
      const conflict = (first: BundleLocation, second: BundleLocation) =>
        new Error(
          `${first.task} bundle output "${first.output}" overlaps the bundle output for "${second.task}". Choose a separate bundleDirectory in nx.json or adjust the target output.`,
        );
      if (!onError) throw conflict(other, location);
      onError(other.owner, conflict(other, location));
      if (other.owner !== location.owner)
        onError(location.owner, conflict(location, other));
    }
    bundles.push(location);
  }
  return bundles;
}

export function rejectBundleSourceOverlap(
  bundles: BundleLocation[],
  file: string,
  path: string,
  label: string,
): void {
  const location = canonicalLocation(path);
  const collision = bundles.find(({ path }) => pathsOverlap(path, location));
  if (collision) {
    throw new Error(
      `${collision.task} bundle output "${collision.output}" overlaps the ${label} OpenAPI input "${file}". Choose a separate bundleDirectory in nx.json or relocate the input.`,
    );
  }
}

export function rejectDeclaredBundleInputOverlap(
  bundles: BundleLocation[],
  workspaceRoot: string,
  projectRoot: string,
  additional: string[],
  source: string,
): void {
  if (!additional.length) return;
  const canonicalRoot = canonicalLocation(workspaceRoot);
  for (const fileset of additionalInputFilesets(additional, source)) {
    const workspacePattern = fileset.startsWith('{projectRoot}/')
      ? posix.join(projectRoot, fileset.slice('{projectRoot}/'.length))
      : fileset.slice('{workspaceRoot}/'.length);
    const matches = (file: string) =>
      minimatch(file, workspacePattern, { dot: true, nocase: true });
    for (const bundle of bundles) {
      const canonicalOutput = relative(canonicalRoot, bundle.path)
        .split(sep)
        .join('/');
      if (matches(bundle.output) || matches(canonicalOutput)) {
        throw new Error(
          `${bundle.task} bundle output "${bundle.output}" overlaps ${source} metadata.openapi.additionalInputs fileset "${fileset}". Choose a separate bundleDirectory in nx.json or relocate the input.`,
        );
      }
    }
  }
}

interface OutputReservation {
  manifest: string;
  directory: string;
  path: string;
}

const codegenManifests = [
  ['openapi-go', 'openapi-go.json', 'OPENAPI_GO_GRAPH_MANIFEST'],
  ['asyncapi', 'asyncapi.codegen.json', 'ASYNCAPI_GRAPH_MANIFEST'],
  ['protobuf', 'protobuf.codegen.json', 'PROTOBUF_GRAPH_MANIFEST'],
] as const;

export function codegenOutputReservations(
  workspaceRoot: string,
  projects: Record<string, ProjectConfiguration>,
  registrations: NxJsonConfiguration['plugins'] = [],
  openApiReports = false,
): OutputReservation[] {
  const goRegistered = registrations.some(
    (registration) =>
      (typeof registration === 'string'
        ? registration
        : registration.plugin) === '@hao-nx-toolkit/openapi-go',
  );
  const reportPlugins = new Set(
    registrations.flatMap((registration) =>
      typeof registration !== 'string' &&
      registration.options &&
      typeof registration.options === 'object' &&
      'onGraphError' in registration.options &&
      registration.options.onGraphError === 'report'
        ? [registration.plugin]
        : [],
    ),
  );
  const reservations: OutputReservation[] = [];
  for (const { root, metadata, targets } of Object.values(projects)) {
    for (const [plugin, filename, code] of codegenManifests) {
      const manifest = posix.join(root, filename);
      const packageName = '@hao-nx-toolkit/' + plugin;
      const diagnostics: unknown = metadata?.contractDiagnostics?.[plugin];
      const discoveryFailed =
        Array.isArray(diagnostics) &&
        diagnostics.some(
          (entry) =>
            entry?.plugin === packageName &&
            entry.file === manifest &&
            entry.code === code,
        );
      // Go dependency inference reads each existing marker beside an Nx
      // project, even if an authored target replaces the inferred target.
      const participates =
        (openApiReports || reportPlugins.has(packageName)) &&
        (Object.values(targets ?? {}).some(
          ({ executor }) => executor === packageName + ':codegen',
        ) ||
          (plugin === 'asyncapi' && metadata?.asyncapiCodegen === true) ||
          (plugin === 'protobuf' && metadata?.protobufCodegen === true) ||
          (plugin === 'openapi-go' &&
            goRegistered &&
            existsSync(join(workspaceRoot, manifest))));
      if (!discoveryFailed && !participates) continue;

      // The manifest still owns its output if Nx hides or overrides the
      // target output. Dependency diagnostics are published after this hook.
      let reservation: OutputReservation | undefined;
      try {
        const file = resolveWorkspacePath(
          join(workspaceRoot, root),
          filename,
          'Codegen manifest',
        );
        const declaration = readJsonFile<{ outputDirectory?: unknown }>(file);
        if (
          !declaration ||
          typeof declaration !== 'object' ||
          Array.isArray(declaration)
        )
          throw new Error('Expected a codegen manifest object.');
        const output = declaration.outputDirectory;
        const directory = posix.join(
          root,
          normalizeRelativePath(
            plugin === 'asyncapi' && output === undefined
              ? 'generated'
              : output,
            'outputDirectory',
          ),
        );
        reservation = {
          manifest,
          directory,
          path: canonicalLocation(join(workspaceRoot, directory)),
        };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code && !['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP'].includes(code))
          throw error;
        // An unreadable or ambiguous declaration reserves the project root.
      }
      reservations.push(
        reservation ?? {
          manifest,
          directory: root,
          path: canonicalLocation(join(workspaceRoot, root)),
        },
      );
    }
  }
  return reservations;
}

export function rejectReservedOutputOverlap(
  bundle: BundleLocation,
  reservations: OutputReservation[],
): void {
  const claim = reservations.find(({ path }) =>
    pathsOverlap(bundle.path, path),
  );
  if (claim) {
    throw new Error(
      `${bundle.task} bundle output "${bundle.output}" overlaps reserved output "${claim.directory}" from "${claim.manifest}". Fix this manifest or its generation inputs, or choose a separate bundle output.`,
    );
  }
}

export function rejectExistingOutputOverlap(
  workspaceRoot: string,
  projects: ReadonlyMap<string, ProjectConfiguration>,
  bundle: BundleLocation,
  projectRoot: string,
  proposedFiles: Iterable<string>,
): void {
  const root = canonicalLocation(join(workspaceRoot, projectRoot));
  const proposed = [bundle.output, ...proposedFiles].map((file) => ({
    file,
    path: canonicalLocation(join(workspaceRoot, file)),
  }));
  for (const [name, project] of projects) {
    for (const [target, config] of Object.entries(project.targets ?? {})) {
      if (config.executor === openApiBundleExecutor || !config.outputs?.length)
        continue;
      // Exclusion globs can carve holes out of an otherwise complete output.
      if (config.outputs.some((output) => output.startsWith('!'))) continue;
      for (const declaration of config.outputs) {
        const output = declaredOutputLocation(
          declaration,
          project.root,
          config,
        );
        if (!output) continue;
        const path = canonicalLocation(join(workspaceRoot, output));
        const conflict = proposed.find((candidate) =>
          pathsOverlap(candidate.path, path),
        );
        const rootInOutput =
          root.toLowerCase() === path.toLowerCase() ||
          root.toLowerCase().startsWith(path.toLowerCase() + sep);
        if (conflict || rootInOutput) {
          const label =
            conflict?.file === bundle.output ? 'bundle output' : 'project path';
          throw new Error(
            `${bundle.task} ${label} "${conflict?.file ?? projectRoot}" overlaps Nx output "${output}" from "${name}:${target}". Choose a separate bundleDirectory in nx.json or a separate --directory.`,
          );
        }
      }
    }
  }
}
