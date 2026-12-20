import type { ProjectConfiguration } from '@nx/devkit';
import { posix } from 'node:path';
import { overlaps } from '../config/codegen';
import { escapeOutputPath } from '../config/nx-output';
import { assertGeneratedOwnership } from '../config/generated-files';
import { protobufBundleExecutor } from '../devkit/contract';
import { loadCodegen } from '../tools/codegen-identity';

const plugin = '@hao-nx-toolkit/protobuf';
export const codegenExecutor = plugin + ':codegen';

export function codegenRuntime(root: string): string {
  const encoded = Buffer.from(root).toString('base64');
  // Node startup warnings may include a process ID, which destabilizes the Nx runtime hash.
  return `node --no-warnings -e "const p=require('node:path');const r=p.dirname(require.resolve('${plugin}/package.json'));process.stdout.write(require(p.join(r,'dist/tools/codegen-identity.js')).codegenIdentity(process.cwd(),Buffer.from('${encoded}','base64').toString('utf8')))"`;
}

export function validateCodegenTarget(
  workspaceRoot: string,
  name: string,
  projects: Record<string, ProjectConfiguration>,
): void {
  const project = projects[name];
  const settings = loadCodegen(workspaceRoot, project.root);
  const target = Object.values(project.targets ?? {}).filter(
    (item) => item.executor === codegenExecutor,
  );
  const parent = Object.hasOwn(projects, settings.contract)
    ? projects[settings.contract]
    : undefined;
  const bundle = Object.entries(parent?.targets ?? {}).find(
    ([, candidate]) => candidate.executor === protobufBundleExecutor,
  )?.[0];
  if (
    target.length !== 1 ||
    (!settings.cache && target[0].cache !== false) ||
    !bundle ||
    target[0].outputs?.length !== 1 ||
    target[0].outputs[0] !==
      '{workspaceRoot}/' + escapeOutputPath(settings.outputPath) ||
    !target[0].inputs?.some(
      (item) =>
        typeof item === 'object' &&
        'runtime' in item &&
        item.runtime === codegenRuntime(project.root),
    ) ||
    !target[0].inputs.some(
      (item) =>
        typeof item === 'object' &&
        'dependentTasksOutputFiles' in item &&
        item.dependentTasksOutputFiles === '**/schema.binpb',
    ) ||
    !target[0].dependsOn?.some(
      (item) =>
        typeof item === 'object' &&
        Array.isArray(item.projects) &&
        item.projects.length === 1 &&
        item.projects[0] === settings.contract &&
        item.target === bundle &&
        item.params === 'ignore',
    )
  ) {
    throw new Error(
      `${name} must retain the inferred Protobuf codegen output, inputs and bundle dependency. Check target overrides and plugin registration.`,
    );
  }
  for (const [otherName, other] of Object.entries(projects)) {
    const root = posix.normalize(other.root).replace(/\/$/, '');
    if (
      otherName !== name &&
      root !== '.' &&
      overlaps(root, settings.outputPath)
    ) {
      throw new Error(
        `Protobuf output "${settings.outputPath}" overlaps project root "${root}".`,
      );
    }
  }
  assertGeneratedOwnership(settings.output);
}
