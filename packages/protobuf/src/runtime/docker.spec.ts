import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type DockerRuntime,
  probeDockerRuntime,
  readDockerRuntime,
  runDockerGeneration,
} from './docker';

const exec = promisify(execFile);
const verifyDocker = process.env['TOOLKIT_E2E_BUF_RUNTIME'] === '1';
const fixtureBaseImage = 'redis:8.8.0';

it('rejects settings that would bypass the self-contained container runtime', () => {
  const valid = {
    type: 'docker',
    image: 'registry.example.com:5000/codegen/java:1.0',
    platform: 'linux/arm64',
    bufPath: '/opt/bin/buf',
  };
  expect(readDockerRuntime(valid)).toEqual(valid);
  expect(() =>
    readDockerRuntime({ ...valid, workspaceInputs: ['tools/codegen'] }),
  ).toThrow('Unsupported Docker runtime field "workspaceInputs"');
});

it.skipIf(!verifyDocker)(
  'requires the expected Buf version in the image',
  async () => {
    const runtime = readDockerRuntime({
      type: 'docker',
      image: fixtureBaseImage,
      bufPath: '/usr/local/bin/redis-server',
    });
    await expect(probeDockerRuntime(runtime)).rejects.toThrow(
      'Expected Buf 1.76.0',
    );
  },
);

describe.skipIf(!verifyDocker)('Docker generation', () => {
  let folder: string;
  let runtime: DockerRuntime;

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'protobuf-docker-fixture-'));
    const image = 'hao-nx-protobuf-test:' + randomUUID();
    runtime = readDockerRuntime({
      type: 'docker',
      image,
      bufPath: '/fixture',
    });
    await writeFile(
      join(folder, 'Dockerfile'),
      [
        'FROM ' + fixtureBaseImage,
        'COPY --chmod=755 fixture /fixture',
        'VOLUME /anonymous',
      ].join('\n'),
    );
    await writeFile(
      join(folder, 'fixture'),
      [
        '#!/bin/sh',
        'set -eu',
        'if [ "$1" = "--version" ]; then echo 1.76.0; exit; fi',
        '[ "$1 $2 $3 $4 $5 $6 $7" = "generate /input/schema.binpb --template /input/buf.gen.yaml --output /work --disable-symlinks" ]',
        '[ "$PWD" = /work ]',
        'test "$(cat "$2")" = schema',
        'if (echo nope >> "$2") 2>/dev/null; then exit 22; fi',
        'if (echo nope >> "$4") 2>/dev/null; then exit 23; fi',
        'cat "$4" > /work/result',
        'if [ "$(cat "$4")" = cancel ]; then exec sleep 60; fi',
      ].join('\n'),
    );
    await exec('docker', [
      'build',
      '--pull=false',
      '--network=none',
      '-t',
      image,
      folder,
    ]);
  }, 30_000);

  afterAll(async () => {
    await exec('docker', ['image', 'rm', runtime.image]).catch(
      (cause: unknown) => {
        if (!String(cause).includes('No such image')) throw cause;
      },
    );
    await rm(folder, { recursive: true, force: true });
  });

  it.each([undefined, 'mount'] as const)(
    'gives Buf only read-only inputs and an isolated writable output with mode %s',
    async (mode) => {
      const imagePath = join(folder, 'schema.binpb');
      const templatePath = join(folder, 'buf.gen.yaml');
      const outputBase = join(folder, 'output, with spaces ' + mode);
      await mkdir(outputBase);
      await writeFile(imagePath, 'schema');
      await writeFile(templatePath, 'template');
      const identity = await exec('docker', [
        'image',
        'inspect',
        '--format',
        '{{.Id}} {{.Os}}/{{.Architecture}}',
        runtime.image,
      ]);
      const info = vi
        .spyOn(console, 'info')
        .mockImplementation(() => undefined);
      try {
        await runDockerGeneration(
          { ...runtime, mode },
          {
            imagePath,
            templatePath,
            outputBase,
          },
        );
        expect(info).toHaveBeenCalledWith(
          'Buf Docker image ' + identity.stdout.trim(),
        );
      } finally {
        info.mockRestore();
      }
      await expect(readFile(join(outputBase, 'result'), 'utf8')).resolves.toBe(
        'template',
      );
      await expect(readFile(imagePath, 'utf8')).resolves.toBe('schema');
      await expect(readFile(templatePath, 'utf8')).resolves.toBe('template');
    },
    30_000,
  );
  it('cleans up the cancelled container without touching a concurrent one', async () => {
    const imagePath = join(folder, 'cancel.binpb');
    const templatePath = join(folder, 'cancel.yaml');
    const outputBase = join(folder, 'cancel output');
    await mkdir(outputBase);
    await writeFile(imagePath, 'schema');
    await writeFile(templatePath, 'cancel');
    const { stdout } = await exec('docker', [
      'run',
      '--detach',
      '--pull=never',
      '--network=none',
      '--entrypoint',
      '/bin/sh',
      runtime.image,
      '-c',
      'exec sleep 60',
    ]);
    const other = stdout.trim();
    const volume = async (id: string) =>
      (
        await exec('docker', [
          'inspect',
          '--format',
          '{{range .Mounts}}{{if eq .Destination "/anonymous"}}{{.Name}}{{end}}{{end}}',
          id,
        ])
      ).stdout.trim();
    const otherVolume = await volume(other);
    expect(otherVolume).not.toBe('');
    let invocationVolume: string | undefined;
    const controller = new AbortController();
    const result = runDockerGeneration(
      runtime,
      { imagePath, templatePath, outputBase },
      controller.signal,
    );
    // Attach the rejection handler before observing startup, to cover early failure.
    void result.catch(() => undefined);
    try {
      await expect
        .poll(async () => readFile(join(outputBase, 'result'), 'utf8'), {
          timeout: 10_000,
        })
        .toBe('cancel');
      const active = await exec('docker', [
        'ps',
        '--no-trunc',
        '--filter',
        'ancestor=' + runtime.image,
        '--format',
        '{{.ID}}',
      ]);
      const invocation = active.stdout.split('\n').find((id) => id !== other);
      if (!invocation)
        throw new Error('Expected an active generation container');
      invocationVolume = await volume(invocation);
      expect(invocationVolume).not.toBe('');
      controller.abort();
      await expect(result).rejects.toThrow('operation cancelled');
      const list = await exec('docker', [
        'ps',
        '--all',
        '--no-trunc',
        '--filter',
        'ancestor=' + runtime.image,
        '--format',
        '{{.ID}}',
      ]);
      expect(list.stdout.trim()).toBe(other);
      await expect(
        exec('docker', ['volume', 'inspect', invocationVolume]),
      ).rejects.toThrow('no such volume');
      await expect(
        exec('docker', ['volume', 'inspect', otherVolume]),
      ).resolves.toMatchObject({
        stdout: expect.stringContaining(otherVolume),
      });
    } finally {
      controller.abort();
      await result.catch(() => undefined);
      await exec('docker', ['rm', '--force', '--volumes', other]);
      if (invocationVolume) {
        await exec('docker', ['volume', 'rm', invocationVolume]).catch(
          (error) => {
            if (!String(error).includes('no such volume')) throw error;
          },
        );
      }
    }
  }, 30_000);
});

describe.skipIf(process.platform === 'win32')('Docker creation errors', () => {
  it.each([
    [
      'No such container: $4',
      /invalid mount config: bind source path does not exist\.$/,
    ],
    [
      'permission denied',
      /invalid mount config: bind source path does not exist.*container cleanup failed: .*permission denied/s,
    ],
  ] as const)(
    'keeps the mount error when cleanup reports %s',
    async (cleanup, detail) => {
      const bin = await mkdtemp(join(tmpdir(), 'protobuf-docker-cli-'));
      const calls = join(bin, 'calls');
      try {
        await writeFile(
          join(bin, 'docker'),
          [
            '#!/bin/sh',
            'printf "%s\\n" "$1" >> "$DOCKER_TEST_CALLS"',
            'case "$1" in',
            `image) printf "%s %s\\n" sha256:${'a'.repeat(64)} linux/amd64 ;;`,
            'create) printf "%s\\n" "invalid mount config: bind source path does not exist" >&2; exit 1 ;;',
            `rm) printf "%s\\n" "Error response from daemon: ${cleanup}" >&2; exit 1 ;;`,
            'esac',
          ].join('\n'),
          { mode: 0o755 },
        );
        vi.stubEnv('PATH', bin + ':' + process.env['PATH']);
        vi.stubEnv('DOCKER_TEST_CALLS', calls);
        await expect(
          probeDockerRuntime({
            type: 'docker',
            image: 'fixture:1',
            platform: 'linux/amd64',
          }),
        ).rejects.toThrow(detail);
        expect(await readFile(calls, 'utf8')).toBe('image\ncreate\nrm\n');
      } finally {
        vi.unstubAllEnvs();
        await rm(bin, { recursive: true, force: true });
      }
    },
  );
});

it.skipIf(!verifyDocker)('reports an unavailable Docker daemon', async () => {
  const directory = await mkdtemp('/tmp/protobuf-docker-socket-');
  try {
    vi.stubEnv('DOCKER_CONTEXT', undefined);
    vi.stubEnv('DOCKER_HOST', 'unix://' + join(directory, 'absent.sock'));
    await expect(
      probeDockerRuntime({ type: 'docker', image: fixtureBaseImage }),
    ).rejects.toThrow(
      /Docker image inspection failed: .*(?:Docker API|Docker daemon).*absent\.sock/i,
    );
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});

it.skipIf(!verifyDocker)(
  'reports the local image platform mismatch',
  async () => {
    const { stdout } = await exec('docker', [
      'image',
      'inspect',
      '--format',
      '{{.Os}}/{{.Architecture}}',
      fixtureBaseImage,
    ]);
    const actual = stdout.trim();
    const platform = actual === 'linux/amd64' ? 'linux/arm64' : 'linux/amd64';
    await expect(
      probeDockerRuntime({ type: 'docker', image: fixtureBaseImage, platform }),
    ).rejects.toThrow(`is ${actual}, expected ${platform}`);
  },
);
