import { relativePath } from '../generators/locations';

const defaults = {
  lintTargetName: 'lint',
  formatCheckTargetName: 'format-check',
  formatTargetName: 'format',
  bundleTargetName: 'bundle',
  breakingTargetName: 'breaking',
  codegenTargetName: 'codegen',
  checkGeneratedTargetName: 'check-generated',
  checkDeletionsTargetName: 'check-deletions',
};

export function parseProtobufPluginOptions(raw?: unknown) {
  if (
    raw !== undefined &&
    (!raw || typeof raw !== 'object' || Array.isArray(raw))
  ) {
    throw new Error('Protobuf plugin options must be an object.');
  }
  const input = (raw ?? {}) as Record<string, unknown>;
  const targetNames = { ...defaults };
  for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
    const value = input[key] ?? defaults[key];
    if (typeof value !== 'string' || !/^[\w.-]+$/.test(value)) {
      throw new Error(`Invalid Protobuf ${key}: expected one Nx target name.`);
    }
    targetNames[key] = value;
  }
  if (
    new Set(Object.values(targetNames)).size !== Object.keys(defaults).length
  ) {
    throw new Error('Protobuf target names must be distinct.');
  }
  const directory = input.bundleDirectory ?? 'dist/contracts/protobuf';
  if (typeof directory !== 'string')
    throw new Error('Expected a Protobuf bundleDirectory path.');
  const bundleDirectory = relativePath(directory, 'Protobuf bundleDirectory');
  if (
    bundleDirectory === '.' ||
    bundleDirectory
      .split('/')
      .some((part) => ['.git', '.nx', 'node_modules'].includes(part))
  ) {
    throw new Error(
      'Choose a Protobuf bundleDirectory below the workspace outside reserved directories.',
    );
  }
  return { ...targetNames, bundleDirectory };
}
