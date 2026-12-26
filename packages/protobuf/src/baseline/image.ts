import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { readBufWorkspace } from '../config/workspace';
import { parseYamlConfig } from '../config/yaml';
import { relativePath } from '../generators/locations';
import { invokeBuf, type Report } from '../executors/compatibility';
import type { Snapshot } from './git';

export function buildHistoricalImage(
  root: string,
  staging: string,
  snapshot: Snapshot,
  oldRoot: string,
) {
  const configPath = posix.join(oldRoot, 'buf.yaml');
  const config = snapshot.read(configPath).toString('utf8');
  const { modulePath, hasDependencies } = readBufWorkspace(config, configPath);
  if (hasDependencies) {
    snapshot.read(posix.join(oldRoot, 'buf.lock'));
    throw new Error(
      'Historical registry dependencies require a trusted baselineFile built with the tracked buf.lock. Git comparison does not download historical modules.',
    );
  }
  const historical = join(staging, 'historical');
  mkdirSync(historical);
  writeFileSync(join(historical, 'buf.yaml'), config);
  const oldModule = posix.join(oldRoot, modulePath);
  for (const file of snapshot.paths.filter(
    (file) => file.startsWith(oldModule + '/') && file.endsWith('.proto'),
  )) {
    const path = join(
      historical,
      relativePath(file.slice(oldRoot.length + 1), 'Historical proto path'),
    );
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, snapshot.read(file));
  }
  const output = join(staging, 'baseline.binpb');
  const result = invokeBuf(root, historical, ['build', '--output', output]);
  if (result.status !== 0) {
    throw new Error(
      `Cannot build historical Protobuf workspace "${oldRoot}" at "${snapshot.sha}". Verify tracked imports or supply a trusted baselineFile. ${result.stderr || result.stdout}`.trim(),
    );
  }
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, stable(item)]),
  );
}

function policy(text: string, label: string) {
  const yaml = parseYamlConfig(text, label);
  const modules = Array.isArray(yaml.modules) ? yaml.modules[0] : undefined;
  return stable({
    breaking: yaml.breaking ?? { use: ['FILE'] },
    lint: yaml.lint ?? { use: ['STANDARD'] },
    moduleLint: modules?.lint,
    moduleBreaking: modules?.breaking,
    includes: modules?.includes,
    excludes: modules?.excludes,
  });
}

export function checkPolicy(
  snapshot: Snapshot,
  oldRoot: string,
  config: string,
  report: Report,
) {
  const oldConfig = posix.join(oldRoot, 'buf.yaml');
  if (
    JSON.stringify(
      policy(snapshot.read(oldConfig).toString('utf8'), oldConfig),
    ) === JSON.stringify(policy(readFileSync(config, 'utf8'), config))
  )
    return true;
  report.status = 'review-required';
  report.findings.push({
    ruleId: 'BUF_POLICY_CHANGED',
    classification: 'review-required',
    action: 'fail',
    severity: 'error',
    location: report.project + '/buf.yaml',
    message:
      'Buf lint, breaking, or module include/exclude settings changed. Review the policy independently before accepting compatibility.',
  });
  return false;
}
