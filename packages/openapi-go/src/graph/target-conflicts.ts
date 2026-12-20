import { readJsonFile, type ProjectConfiguration } from '@nx/devkit';
import { existsSync } from 'node:fs';
import { join, posix } from 'node:path';

interface PackageConfiguration {
  name?: string;
  nx?: Partial<ProjectConfiguration> & { includedScripts?: string[] };
  scripts?: Record<string, string>;
}

export function checkAuthoredTargets(
  workspaceRoot: string,
  root: string,
  targets: ReadonlyArray<{ option: string; name: string; executor: string }>,
): void {
  const projectPath = posix.join(root, 'project.json');
  const manifestPath = posix.join(root, 'package.json');
  const project: Partial<ProjectConfiguration> = existsSync(
    join(workspaceRoot, projectPath),
  )
    ? readJsonFile(join(workspaceRoot, projectPath))
    : {};
  const manifest: PackageConfiguration = existsSync(
    join(workspaceRoot, manifestPath),
  )
    ? readJsonFile(join(workspaceRoot, manifestPath))
    : {};
  const name = project.name ?? manifest.nx?.name ?? manifest.name ?? root;
  const scripts =
    manifest.nx?.includedScripts ?? Object.keys(manifest.scripts ?? {});
  for (const target of targets) {
    const authored = project.targets?.[target.name];
    const fromPackage = manifest.nx?.targets?.[target.name];
    const conflict = [authored, fromPackage].findIndex(
      (config) =>
        config?.command ||
        (config?.executor && config.executor !== target.executor),
    );
    if (conflict >= 0 || (scripts.includes(target.name) && !fromPackage)) {
      const file = conflict === 0 ? projectPath : manifestPath;
      throw new Error(
        `"${file}" project "${name}" already uses target "${target.name}". Set ${target.option} in nx.json to an unused name.`,
      );
    }
  }
}
