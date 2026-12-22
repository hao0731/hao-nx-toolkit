import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { safePath } from '../executors/contract';
import { relativePath } from '../generators/locations';
import { toolVersions } from '../tools/versions';

export interface DockerRuntime {
  type: 'docker';
  image: string;
  mode?: 'mount' | 'build';
  platform?: string;
  bufPath?: string;
  files?: BuildFile[];
  dockerfile?: string;
}

interface BuildFile {
  source: string;
  target: string;
}

export function readDockerRuntime(raw: unknown): DockerRuntime {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Docker runtime must be an object.');
  }
  for (const field of Object.keys(raw)) {
    if (
      ![
        'type',
        'image',
        'platform',
        'bufPath',
        'mode',
        'files',
        'dockerfile',
      ].includes(field)
    ) {
      throw new Error(`Unsupported Docker runtime field "${field}".`);
    }
  }
  const { type, image, platform, bufPath, mode, files, dockerfile } =
    raw as Record<string, unknown>;
  if (
    type !== 'docker' ||
    typeof image !== 'string' ||
    !imagePattern.test(image)
  ) {
    throw new Error(
      'Docker runtime requires a valid image name or SHA-256 digest.',
    );
  }
  if (
    platform !== undefined &&
    (typeof platform !== 'string' || !platformPattern.test(platform))
  ) {
    throw new Error(
      'Docker runtime platform must be linux/amd64 or linux/arm64.',
    );
  }
  if (
    bufPath !== undefined &&
    (typeof bufPath !== 'string' || !bufPathPattern.test(bufPath))
  ) {
    throw new Error(
      'Docker runtime bufPath must be an absolute executable path inside the image.',
    );
  }
  if (mode !== undefined && mode !== 'mount' && mode !== 'build') {
    throw new Error('Docker runtime mode must be mount or build.');
  }
  if ((files !== undefined || dockerfile !== undefined) && mode !== 'build') {
    throw new Error('Docker runtime files and dockerfile require build mode.');
  }
  return {
    type,
    image,
    ...(mode === undefined ? {} : { mode }),
    ...(files === undefined ? {} : { files: readBuildFiles(files) }),
    ...(dockerfile === undefined
      ? {}
      : {
          dockerfile: relativePath(
            dockerfile as string,
            'Docker runtime dockerfile',
          ),
        }),
    ...(platform === undefined ? {} : { platform }),
    ...(bufPath === undefined ? {} : { bufPath }),
  };
}

const imagePattern =
  /^(?=.{1,512}$)(?:[a-z0-9]+(?:[._-][a-z0-9]+)*(?::[0-9]+)?\/)*(?:[a-z0-9]+(?:[._-]+[a-z0-9]+)*)(?::[A-Za-z0-9_][A-Za-z0-9_.-]*)?(?:@sha256:[a-f0-9]{64})?$/;
const platformPattern = /^linux\/(?:amd64|arm64)$/;
const bufPathPattern = /^(?:\/(?!\.{1,2}(?:\/|$))[\w.-]+)+$/;

function readBuildFiles(files: unknown): BuildFile[] {
  if (!Array.isArray(files))
    throw new Error('Docker runtime files must be an array.');
  const destinations = ['/input', '/work'];
  return (files as unknown[]).map((file, index) => {
    const label = `Docker runtime files[${index}]`;
    if (
      !file ||
      typeof file !== 'object' ||
      Array.isArray(file) ||
      Object.keys(file).some((key) => key !== 'source' && key !== 'target')
    ) {
      throw new Error(`${label} must declare a source and target.`);
    }
    const { source, target } = file as Record<string, unknown>;
    const path = relativePath(
      source,
      `${label}.source ${JSON.stringify(source)}`,
    );
    if (typeof target !== 'string' || !bufPathPattern.test(target)) {
      throw new Error(
        `${label}.target ${JSON.stringify(target)} must be an absolute container path.`,
      );
    }
    const destination = target.toLowerCase();
    if (
      destinations.some(
        (existing) =>
          destination === existing ||
          destination.startsWith(existing + '/') ||
          existing.startsWith(destination + '/'),
      )
    ) {
      throw new Error(
        `Overlapping Docker runtime file destination ${JSON.stringify(target)} at ${label}.target.`,
      );
    }
    destinations.push(destination);
    return { source: path, target };
  });
}

const commandTimeout = 30_000;
const generateTimeout = 300_000;

interface ResolvedImage {
  id: string;
  platform: string;
  bufPath: string;
}

async function docker(
  phase: string,
  args: string[],
  timeout = commandTimeout,
  signal?: AbortSignal,
): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)('docker', args, {
      encoding: 'utf8',
      timeout,
      signal,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    return stdout.trim();
  } catch (cause) {
    const failure = cause as NodeJS.ErrnoException & {
      stderr?: string;
      killed?: boolean;
    };
    let detail =
      failure.stderr?.trim() ||
      failure.message.split('\n').slice(1).join('\n').trim();
    if (signal?.aborted) detail = 'operation cancelled';
    else if (failure.killed) detail = 'operation timed out';
    else if (failure.code === 'ENOENT')
      detail = 'Docker CLI is missing from PATH';
    throw new Error(
      `Docker ${phase} failed: ${detail || (phase.startsWith('Buildx') ? 'check the Docker builder and selected platform' : 'check Docker and the local image')}.`,
      { cause },
    );
  }
}

async function resolveImage(
  runtime: DockerRuntime,
  signal?: AbortSignal,
): Promise<ResolvedImage> {
  const requested =
    runtime.platform ??
    (process.arch === 'arm64' ? 'linux/arm64' : 'linux/amd64');
  const output = await docker(
    'image inspection',
    [
      'image',
      'inspect',
      '--format',
      '{{.Id}} {{.Os}}/{{.Architecture}}',
      '--',
      runtime.image,
    ],
    commandTimeout,
    signal,
  );
  const [id, platform] = output.split(' ');
  if (!/^sha256:[a-f0-9]{64}$/.test(id) || !platformPattern.test(platform)) {
    throw new Error(
      `Docker image "${runtime.image}" must be a supported Linux image.`,
    );
  }
  if (platform !== requested) {
    throw new Error(
      `Docker image "${runtime.image}" is ${platform}, expected ${requested}.`,
    );
  }
  return { id, platform, bufPath: runtime.bufPath ?? '/usr/local/bin/buf' };
}

async function runContainer(
  image: ResolvedImage,
  args: string[],
  phase: string,
  options: string[],
  timeout: number,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const name = 'hao-nx-protobuf-' + randomUUID();
  const user = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;
  let primary: unknown;
  let container: string | undefined;
  let stdout = '';
  try {
    // Finish creation before honoring cancellation to obtain a stable cleanup name.
    container = await docker(phase + ' container creation', [
      'create',
      '--name',
      name,
      '--pull=never',
      '--platform',
      image.platform,
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--user',
      user,
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,mode=1777',
      '--env',
      'HOME=/tmp',
      '--env',
      'XDG_CACHE_HOME=/tmp',
      '--entrypoint',
      image.bufPath,
      ...options,
      image.id,
      ...args,
    ]);
    stdout = await docker(phase, ['start', '--attach', name], timeout, signal);
  } catch (error) {
    primary = error;
  }
  try {
    await docker(phase + ' container cleanup', [
      'rm',
      '--force',
      '--volumes',
      container ?? name,
    ]);
  } catch (cleanup) {
    if (primary instanceof Error && cleanup instanceof Error) {
      // A rejected create may leave no object, or it may have completed before
      // its CLI request failed. Try cleanup by the unique name in either case.
      const missing = (
        cleanup.cause as { stderr?: string } | undefined
      )?.stderr?.trim();
      if (
        !container &&
        missing === 'Error response from daemon: No such container: ' + name
      )
        throw primary;
      throw new AggregateError(
        [primary, cleanup],
        primary.message + '\n' + cleanup.message,
        { cause: cleanup },
      );
    }
    throw cleanup;
  }
  if (primary) throw primary;
  return stdout;
}

async function checkBuf(
  image: ResolvedImage,
  signal?: AbortSignal,
): Promise<void> {
  const actual = await runContainer(
    image,
    ['--version'],
    'Buf version check',
    [],
    commandTimeout,
    signal,
  );
  const expected = toolVersions['@bufbuild/buf'];
  if (actual !== expected)
    throw new Error(
      `Expected Buf ${expected} in Docker image, got "${actual}".`,
    );
}

export async function probeDockerRuntime(
  runtime: DockerRuntime,
): Promise<void> {
  return checkBuf(await resolveImage(readDockerRuntime(runtime)));
}

interface GenerationPaths {
  imagePath: string;
  templatePath: string;
  outputBase: string;
  workspaceRoot?: string;
}

export async function runDockerGeneration(
  runtime: DockerRuntime,
  paths: GenerationPaths,
  signal?: AbortSignal,
): Promise<void> {
  const settings = readDockerRuntime(runtime);
  if (settings.mode === 'build') return runBuild(settings, paths, signal);
  await assertLocalDaemon(signal);
  const mounts = await Promise.all([
    bind(paths.imagePath, '/input/schema.binpb', false),
    bind(paths.templatePath, '/input/buf.gen.yaml', false),
    bind(paths.outputBase, '/work', true),
  ]);
  const image = await resolveImage(settings, signal);
  console.info(`Buf Docker image ${image.id} ${image.platform}`);
  await checkBuf(image, signal);
  await runContainer(
    image,
    [
      'generate',
      '/input/schema.binpb',
      '--template',
      '/input/buf.gen.yaml',
      '--output',
      '/work',
      '--disable-symlinks',
    ],
    'Buf generation',
    ['--workdir', '/work', ...mounts.flatMap((mount) => ['--mount', mount])],
    generateTimeout,
    signal,
  );
}

const bundledDockerfile = (hasFiles: boolean) => `ARG BASE_IMAGE
FROM \${BASE_IMAGE} AS generate
ARG BUF_PATH
ENV HOME=/tmp XDG_CACHE_HOME=/tmp
COPY schema.binpb buf.gen.yaml /input/
${hasFiles ? 'COPY files/ /\n' : ''}WORKDIR /work
RUN test "$("$BUF_PATH" --version)" = "${toolVersions['@bufbuild/buf']}" || { echo "Expected Buf ${toolVersions['@bufbuild/buf']} in the Docker image" >&2; exit 1; }
RUN "$BUF_PATH" generate /input/schema.binpb --template /input/buf.gen.yaml --output /work --disable-symlinks
FROM scratch AS export
COPY --from=generate /work/ /
`;

async function runBuild(
  settings: DockerRuntime,
  paths: GenerationPaths,
  signal?: AbortSignal,
): Promise<void> {
  const context = await mkdtemp(
    join(dirname(paths.outputBase), 'build-context-'),
  );
  try {
    await copyFile(paths.imagePath, join(context, 'schema.binpb'));
    await copyFile(paths.templatePath, join(context, 'buf.gen.yaml'));
    for (const file of settings.files ?? []) {
      const { source, mode } = buildInput(
        paths.workspaceRoot,
        file.source,
        'file source',
      );
      const destination = join(context, 'files', file.target.slice(1));
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(source, destination);
      await chmod(destination, mode & 0o777);
    }
    const dockerfile = join(context, 'Dockerfile');
    if (settings.dockerfile !== undefined) {
      const { source } = buildInput(
        paths.workspaceRoot,
        settings.dockerfile,
        'dockerfile',
      );
      await copyFile(source, dockerfile);
    } else {
      await writeFile(
        dockerfile,
        bundledDockerfile(Boolean(settings.files?.length)),
      );
    }
    const platform =
      settings.platform ??
      (process.arch === 'arm64' ? 'linux/arm64' : 'linux/amd64');
    const destination = await realpath(paths.outputBase);
    const dest = 'dest=' + destination;
    const exporter =
      'type=local,' +
      (/[",\r\n]/.test(dest) ? '"' + dest.replaceAll('"', '""') + '"' : dest);
    signal?.throwIfAborted();
    await docker(
      'Buildx generation',
      [
        'buildx',
        'build',
        '--platform',
        platform,
        '--build-arg',
        'BASE_IMAGE=' + settings.image,
        '--build-arg',
        'BUF_PATH=' + (settings.bufPath ?? '/usr/local/bin/buf'),
        '--target',
        'export',
        '--output',
        exporter,
        context,
      ],
      generateTimeout,
      signal,
    );
  } finally {
    await rm(context, { recursive: true, force: true });
  }
}

function buildInput(
  workspaceRoot: string | undefined,
  file: string,
  label: string,
) {
  if (!workspaceRoot)
    throw new Error('Docker build inputs require the workspace root.');
  const source = safePath(workspaceRoot, file);
  const stat = lstatSync(source, { throwIfNoEntry: false });
  if (!stat?.isFile()) {
    throw new Error(
      `Docker runtime ${label} "${file}" must be an existing ordinary file.`,
    );
  }
  return { source, mode: stat.mode };
}

async function assertLocalDaemon(signal?: AbortSignal) {
  const endpoint =
    (!process.env['DOCKER_CONTEXT'] && process.env['DOCKER_HOST']) ||
    (await docker(
      'context inspection',
      [
        'context',
        'inspect',
        '--format',
        '{{(index .Endpoints "docker").Host}}',
      ],
      commandTimeout,
      signal,
    ));
  if (!/^(unix|npipe):\/\//.test(endpoint)) {
    throw new Error(
      'Docker runtime requires a local daemon via a Unix socket or named pipe for bind mounts.',
    );
  }
}

async function bind(
  host: string,
  container: string,
  writable: boolean,
): Promise<string> {
  const inspected = await lstat(host);
  if (writable ? !inspected.isDirectory() : !inspected.isFile()) {
    throw new Error(
      `Docker runtime requires an ordinary ${writable ? 'output directory' : 'input file'} at "${host}".`,
    );
  }
  if (writable && (await readdir(host)).length !== 0) {
    throw new Error('Docker runtime requires an empty staging directory.');
  }
  const source = await realpath(host);
  if (/[\r\n]/.test(source)) {
    throw new Error('Docker cannot bind a staging path containing a newline.');
  }
  // The Docker CLI parses --mount as CSV, independently of argv escaping.
  const sourceField = '"source=' + source.replaceAll('"', '""') + '"';
  return `type=bind,${sourceField},target=${container}${writable ? '' : ',readonly'}`;
}
