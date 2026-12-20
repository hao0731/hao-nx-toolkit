import { posix } from 'node:path';
import { parseYamlConfig } from './yaml';

export function readBufWorkspace(source: string, label: string) {
  const config = parseYamlConfig(source, label);
  if (config.version !== 'v2') {
    throw new Error(
      `${label} must use Buf v2. Migrate the workspace before adopting it.`,
    );
  }
  if (
    config.modules !== undefined &&
    (!Array.isArray(config.modules) || config.modules.length !== 1)
  ) {
    throw new Error(
      `${label} must declare exactly one module. Split multi-module configurations into separate contracts.`,
    );
  }
  const path: unknown = Array.isArray(config.modules)
    ? config.modules[0]?.path
    : '.';
  if (
    typeof path !== 'string' ||
    !path.trim() ||
    posix.isAbsolute(path) ||
    /[\\:]/.test(path) ||
    path.includes('\0') ||
    path.split('/').includes('..')
  ) {
    throw new Error(
      `${label} must use a module path within the contract directory.`,
    );
  }
  if (
    config.deps !== undefined &&
    (!Array.isArray(config.deps) ||
      !config.deps.every((dep) => typeof dep === 'string' && dep.trim()))
  ) {
    throw new Error(`${label} must list dependency names under deps.`);
  }
  return {
    modulePath: posix.normalize(path),
    hasDependencies: Array.isArray(config.deps) && config.deps.length > 0,
  };
}
