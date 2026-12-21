import type { ExecutorContext, TargetConfiguration } from '@nx/devkit';
import {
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
import { resolveProtobufContract } from '../devkit/contract';
import { loadCodegen } from '../tools/codegen-identity';
import {
  checkLocalGenerator,
  findLocalGenerator,
} from '../tools/local-generators';
import { runBuf, safePath } from './contract';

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

function generate(context: ExecutorContext, checkOnly: boolean) {
  const { root, projectName, projectGraph } = context;
  const project = projectName && projectGraph?.nodes[projectName]?.data;
  if (!project || !projectGraph)
    throw new Error('Select a Protobuf generated project.');
  const settings = loadCodegen(root, project.root);
  const contract = resolveProtobufContract(projectGraph, settings.contract);
  const image = safePath(root, contract.bundle.output);
  const output = settings.output;
  if (checkOnly && settings.generatedMode !== 'committed') {
    throw new Error('check-generated requires committed Protobuf output.');
  }
  if (!checkOnly) assertGeneratedOwnership(output);
  const plugins = settings.template.plugins.map((plugin) => {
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
  const knownOutput = settings.template.plugins.every(isPinnedGenerator);
  const staging = checkOnly
    ? mkdtempSync(join(tmpdir(), 'protobuf-drift-'))
    : acquireStaging(output);
  const previous = join(staging, 'previous');
  let preserveStaging = false;
  try {
    const work = join(staging, 'work');
    mkdirSync(work);
    const template = join(staging, 'buf.gen.yaml');
    writeFileSync(template, JSON.stringify({ ...settings.template, plugins }));
    if (
      !runBuf(root, settings.cwd ?? work, [
        'generate',
        image,
        '--template',
        template,
        '--output',
        work,
      ])
    ) {
      return { success: false };
    }
    const relativeOutput = settings.outputPath.slice(project.root.length + 1);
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
      compareOutput(
        candidate,
        output,
        projectName ?? '',
        project.targets ?? {},
      );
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
  } finally {
    if (!preserveStaging) rmSync(staging, { recursive: true, force: true });
  }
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
