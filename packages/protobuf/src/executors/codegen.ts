import type { ExecutorContext, TargetConfiguration } from '@nx/devkit';
import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  lstatSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  assertGeneratedOwnership,
  generatedFiles,
  generatedFileDigest,
  isProtobufGenerated,
  ownershipFile,
} from '../config/generated-files';
import {
  executableFromPath,
  generatorTool,
  isPinnedGenerator,
} from '../config/template';
import { codegenProjectFiles, workspaceCodegenRuntime } from '../config/plugin';
import { runDockerGeneration } from '../runtime/docker';
import { resolveProtobufContract } from '../devkit/contract';
import { loadCodegen } from '../tools/codegen-identity';
import {
  checkLocalGenerator,
  findLocalGenerator,
} from '../tools/local-generators';
import { readBufVersion, resolveBuf } from '../tools/buf';
import { safePath } from './contract';

export default async function codegen(
  _options: object,
  context: ExecutorContext,
) {
  return generate(context, false);
}

export async function checkGenerated(
  _options: object,
  context: ExecutorContext,
) {
  return generate(context, true);
}

async function generate(context: ExecutorContext, checkOnly: boolean) {
  const { root, projectName, projectGraph } = context;
  const project = projectName && projectGraph?.nodes[projectName]?.data;
  if (!project || !projectGraph)
    throw new Error('Select a Protobuf generated project.');
  const settings = loadCodegen(
    root,
    project.root,
    undefined,
    workspaceCodegenRuntime(
      context.nxJsonConfiguration,
      project.root,
      codegenProjectFiles(root, project.root),
    ),
  );
  const contract = resolveProtobufContract(projectGraph, settings.contract);
  const image = safePath(root, contract.bundle.output);
  const output = settings.output;
  if (checkOnly && settings.generatedMode !== 'committed') {
    throw new Error('check-generated requires committed Protobuf output.');
  }
  if (!checkOnly) assertGeneratedOwnership(output);
  const { runtime } = settings;
  const plugins = settings.template.plugins.map((plugin) => {
    if (runtime.type === 'docker') {
      return 'protoc_builtin' in plugin && plugin.protoc_path === undefined
        ? { ...plugin, protoc_path: 'protoc' }
        : plugin;
    }
    if ('protoc_builtin' in plugin) {
      if (plugin.protoc_path !== undefined) return plugin;
      const executable = findLocalGenerator(root, 'protoc');
      checkLocalGenerator('protoc', executable, root);
      return { ...plugin, protoc_path: executable };
    }
    const tool = generatorTool(plugin);
    if (
      !executableFromPath(tool) ||
      (settings.cwd && !isPinnedGenerator(plugin))
    ) {
      return plugin;
    }
    const executable = findLocalGenerator(settings.cwd ?? root, tool);
    checkLocalGenerator(tool, executable, settings.cwd ?? root);
    return { ...plugin, local: [executable, ...plugin.local.slice(1)] };
  });
  const knownOutput =
    runtime.type === 'local' &&
    settings.template.plugins.every(isPinnedGenerator);
  const staging = checkOnly
    ? mkdtempSync(join(tmpdir(), 'protobuf-drift-'))
    : acquireStaging(output);
  const previous = join(staging, 'previous');
  let preserveStaging = false;
  const relativeOutput = settings.outputPath.slice(project.root.length + 1);
  const targets = project.targets ?? {};
  async function stageAndPublish() {
    const work = join(staging, 'work');
    mkdirSync(work);
    const template = join(staging, 'buf.gen.yaml');
    writeFileSync(template, JSON.stringify({ ...settings.template, plugins }));
    const controller = new AbortController();
    const abort = () =>
      controller.abort(new Error('Buf generation cancelled.'));
    process.on('SIGINT', abort);
    process.on('SIGTERM', abort);
    try {
      if (runtime.type === 'docker') {
        const imagePath = join(staging, 'schema.binpb');
        copyFileSync(image, imagePath);
        await runDockerGeneration(
          runtime,
          {
            imagePath,
            templatePath: template,
            outputBase: work,
            workspaceRoot: root,
          },
          controller.signal,
        );
      } else {
        const timeout = setTimeout(() => {
          controller.abort(
            new Error('Buf generation timed out after 300 seconds.'),
          );
        }, 300_000);
        try {
          const generated = await generateLocally(
            root,
            settings.cwd ?? work,
            image,
            template,
            work,
            controller.signal,
          );
          if (!generated) return { success: false };
        } finally {
          clearTimeout(timeout);
        }
      }
      controller.signal.throwIfAborted();
    } finally {
      process.off('SIGINT', abort);
      process.off('SIGTERM', abort);
    }
    const candidate = join(work, ...relativeOutput.split('/'));
    if (
      generatedFiles(work).some(
        (file) => !file.startsWith(relativeOutput + '/'),
      )
    ) {
      throw new Error(
        'Buf wrote files outside the declared Protobuf output directory.',
      );
    }
    const files = generatedFiles(candidate);
    if (
      !files.length ||
      (knownOutput &&
        files.some((file) => !isProtobufGenerated(candidate, file)))
    ) {
      throw new Error(
        'Expected Protobuf generated source files from the local plugins.',
      );
    }
    writeFileSync(
      join(candidate, ownershipFile),
      JSON.stringify(
        knownOutput
          ? { files }
          : {
              files,
              opaqueDigests: Object.fromEntries(
                files.map((file) => [
                  file,
                  generatedFileDigest(candidate, file),
                ]),
              ),
            },
        null,
        2,
      ) + '\n',
      { flag: 'wx' },
    );
    if (checkOnly) {
      compareOutput(candidate, output, projectName ?? '', targets);
      return { success: true };
    }
    assertGeneratedOwnership(output);
    const exists = lstatSync(output, { throwIfNoEntry: false }) !== undefined;
    if (exists) renameSync(output, previous);
    try {
      renameSync(candidate, output);
    } catch (cause) {
      if (exists) {
        preserveStaging = true;
        renameSync(previous, output);
        preserveStaging = false;
      }
      throw cause;
    }
    return { success: true };
  }

  const removeStaging = () => {
    if (!preserveStaging) rmSync(staging, { recursive: true, force: true });
  };
  let result: Awaited<ReturnType<typeof stageAndPublish>>;
  try {
    result = await stageAndPublish();
  } catch (error) {
    try {
      removeStaging();
    } catch (cleanup) {
      throw new AggregateError(
        [error, cleanup],
        String(error) + '\nProtobuf staging cleanup failed: ' + String(cleanup),
        { cause: cleanup },
      );
    }
    throw error;
  }
  removeStaging();
  return result;
}

function generateLocally(
  root: string,
  cwd: string,
  image: string,
  template: string,
  output: string,
  signal: AbortSignal,
): Promise<boolean> {
  const buf = resolveBuf(root);
  readBufVersion(root);
  signal.throwIfAborted();
  const windows = process.platform === 'win32';
  const child = spawn(
    buf.executable,
    [
      ...buf.args,
      'generate',
      image,
      '--template',
      template,
      '--output',
      output,
      '--disable-symlinks',
    ],
    {
      cwd,
      stdio: ['ignore', 'inherit', 'inherit'],
      detached: !windows,
      windowsHide: true,
    },
  );
  return new Promise((resolve, reject) => {
    const stop = () => {
      if (child.pid === undefined) return;
      try {
        // Buf starts child processes for local generators. Terminate the whole invocation.
        if (windows) {
          execFileSync(
            'taskkill.exe',
            ['/PID', String(child.pid), '/T', '/F'],
            {
              stdio: 'ignore',
              timeout: 10_000,
              windowsHide: true,
            },
          );
        } else {
          process.kill(-child.pid, 'SIGKILL');
        }
      } catch {
        child.kill('SIGKILL');
      }
    };
    signal.addEventListener('abort', stop, { once: true });
    child.once('error', reject);
    child.once('close', (code, terminationSignal) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) {
        reject(signal.reason);
      } else {
        if (terminationSignal)
          console.error(`Buf generate terminated with ${terminationSignal}.`);
        resolve(code === 0);
      }
    });
  });
}

function acquireStaging(output: string) {
  mkdirSync(dirname(output), { recursive: true });
  const staging = output + '.protobuf-staging';
  try {
    mkdirSync(staging, { mode: 0o700 });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
    throw new Error(
      `Generation already holds "${staging}". Check for a running generation before removing stale staging files.`,
      { cause },
    );
  }
  return staging;
}

function compareOutput(
  candidate: string,
  output: string,
  project: string,
  targets: Record<string, TargetConfiguration>,
) {
  const expected = new Set(generatedFiles(candidate));
  const actual = new Set(generatedFiles(output));
  const differences = [
    ...[...expected].flatMap((file) =>
      !actual.has(file)
        ? [`missing: ${file}`]
        : generatedFileDigest(candidate, file) !==
            generatedFileDigest(output, file)
          ? [`modified: ${file}`]
          : [],
    ),
    ...[...actual]
      .filter((file) => !expected.has(file))
      .map((file) => `extra: ${file}`),
  ];
  if (differences.length) {
    const target =
      Object.entries(targets).find(
        ([, configuration]) =>
          configuration.executor === '@hao-nx-toolkit/protobuf:codegen',
      )?.[0] ?? 'codegen';
    throw new Error(
      `Protobuf generated output differs:\n${differences.join('\n')}\nReview the differences, move or remove unowned files, then run nx run ${project}:${target}.`,
    );
  }
}
