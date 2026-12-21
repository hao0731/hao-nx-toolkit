import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { promisify } from 'node:util';
import { toolVersions } from '../tools/versions';

export interface DockerRuntime {
  type: 'docker';
  image: string;
  platform?: string;
  bufPath?: string;
}

export function readDockerRuntime(raw: unknown): DockerRuntime {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Docker runtime must be an object.');
  }
  for (const field of Object.keys(raw)) {
    if (!['type', 'image', 'platform', 'bufPath'].includes(field)) {
      throw new Error(`Unsupported Docker runtime field "${field}".`);
    }
  }
  const { type, image, platform, bufPath } = raw as Record<string, unknown>;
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
  return {
    type,
    image,
    ...(platform === undefined ? {} : { platform }),
    ...(bufPath === undefined ? {} : { bufPath }),
  };
}

const imagePattern =
  /^(?=.{1,512}$)(?:[a-z0-9]+(?:[._-][a-z0-9]+)*(?::[0-9]+)?\/)*(?:[a-z0-9]+(?:[._-]+[a-z0-9]+)*)(?::[A-Za-z0-9_][A-Za-z0-9_.-]*)?(?:@sha256:[a-f0-9]{64})?$/;
const platformPattern = /^linux\/(?:amd64|arm64)$/;
const bufPathPattern = /^(?:\/(?!\.{1,2}(?:\/|$))[\w.-]+)+$/;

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
      `Docker ${phase} failed: ${detail || 'check Docker and the local image'}.`,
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
}

export async function runDockerGeneration(
  runtime: DockerRuntime,
  paths: GenerationPaths,
  signal?: AbortSignal,
): Promise<void> {
  const settings = readDockerRuntime(runtime);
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
