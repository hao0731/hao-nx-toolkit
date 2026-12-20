import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import {
  resolveGitBaseline,
  withFileBaseline,
  withGitBaselineBundle,
} from './index';

const workspaces: string[] = [];
function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'openapi-baseline-test-'));
  workspaces.push(root);
  return root;
}

function git(root: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

function commit(root: string): string {
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Contract fixture');
  return git(root, 'rev-parse', 'HEAD');
}

afterEach(() => {
  for (const root of workspaces.splice(0))
    rmSync(root, { recursive: true, force: true });
});

it('pins a moving ref and reads only from the historical commit without touching the index', () => {
  const root = workspace();
  git(root, 'init', '-q');
  writeFileSync(join(root, 'openapi.yaml'), 'historical');
  const sha = commit(root);
  git(root, 'branch', 'baseline', sha);

  const snapshot = resolveGitBaseline(root, 'baseline');
  writeFileSync(join(root, 'openapi.yaml'), 'current');
  const head = commit(root);
  git(root, 'branch', '-f', 'baseline', head);
  writeFileSync(join(root, 'openapi.yaml'), 'staged');
  git(root, 'add', 'openapi.yaml');
  const status = git(root, 'status', '--porcelain');

  expect(snapshot.sha).toBe(sha);
  expect(snapshot.files).toEqual(['openapi.yaml']);
  expect(snapshot.read('openapi.yaml')?.toString()).toBe('historical');
  expect(
    resolveGitBaseline(root, 'baseline').read('openapi.yaml')?.toString(),
  ).toBe('current');
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(root, 'status', '--porcelain')).toBe(status);
});

it('gives actionable fetch guidance for an unresolvable ref in a shallow clone', () => {
  const origin = workspace();
  git(origin, 'init', '-q');
  writeFileSync(join(origin, 'openapi.yaml'), 'historical');
  const old = commit(origin);
  writeFileSync(join(origin, 'openapi.yaml'), 'current');
  commit(origin);

  const clone = workspace();
  git(clone, 'clone', '-q', '--depth=1', pathToFileURL(origin).href, '.');
  expect(() => resolveGitBaseline(clone, old)).toThrow(
    /shallow.+git fetch.+baselineFile/is,
  );
});

const simpleOpenApi =
  'openapi: 3.0.3\ninfo: {title: Greetings, version: 1.0.0}\npaths: {}\n';

it('passes validated artifact bytes and identity through a temporary file and removes it even if comparison fails', async () => {
  const root = workspace();
  const file = 'current baseline.yaml';
  writeFileSync(join(root, file), simpleOpenApi);
  const failure = new Error('comparison failed');
  let temporary: string | undefined;

  await expect(
    withFileBaseline(root, file, ({ path, identity }) => {
      temporary = path;
      expect(path).not.toBe(join(root, file));
      expect(readFileSync(path, 'utf8')).toBe(simpleOpenApi);
      expect(identity).toEqual({
        kind: 'file',
        file,
        sha256:
          '480c7d92b54b64f782801db5a7243ba32da6bd6a6ed6162d94acfabb448410ac',
      });
      throw failure;
    }),
  ).rejects.toThrow(failure);
  if (temporary === undefined) throw new Error('Baseline was never compared.');
  expect(existsSync(temporary)).toBe(false);
  expect(readFileSync(join(root, file), 'utf8')).toBe(simpleOpenApi);
});

it('rejects an artifact that references another file even when that file exists', async () => {
  const root = workspace();
  writeFileSync(join(root, 'body.yaml'), 'type: string\n');
  writeFileSync(
    join(root, 'baseline.yaml'),
    simpleOpenApi + 'components:\n  schemas:\n    Body: {$ref: ./body.yaml}\n',
  );
  await expect(
    withFileBaseline(root, 'baseline.yaml', () => 'compared'),
  ).rejects.toThrow(/baselineFile.+self-contained.+body.yaml/i);
});

it('rejects a bundled artifact whose local JSON pointer has no target', async () => {
  const root = workspace();
  writeFileSync(
    join(root, 'baseline.yaml'),
    simpleOpenApi +
      'components:\n  schemas:\n    Body: {$ref: "#/components/schemas/Missing"}\n',
  );
  await expect(
    withFileBaseline(root, 'baseline.yaml', () => 'compared'),
  ).rejects.toThrow(/baselineFile.+unresolved.+Missing/i);
});

function installFixtureBundler(root: string): void {
  const directory = join(root, 'node_modules', '@redocly', 'cli');
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'package.json'),
    JSON.stringify({
      version: '2.97.0',
      bin: { redocly: 'cli.cjs' },
    }),
  );
  writeFileSync(
    join(directory, 'cli.cjs'),
    `
    const { readFileSync, writeFileSync } = require('node:fs');
    const { dirname, resolve } = require('node:path');
    const args = process.argv.slice(2);
    const read = file => JSON.parse(readFileSync(file, 'utf8'));
    const spec = read(args[1]);
    const target = spec.components.schemas.Body.$ref;
    spec.components.schemas.Body = read(resolve(dirname(args[1]), target));
    writeFileSync(args[args.indexOf('--output') + 1], JSON.stringify(spec));
  `,
  );
}

function writeHistoricalContract(
  root: string,
  reference = '../shared/body.json',
): void {
  mkdirSync(join(root, 'contracts'), { recursive: true });
  writeFileSync(
    join(root, 'contracts', 'openapi.json'),
    JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Shipping', version: '1.0.0' },
      paths: {},
      components: { schemas: { Body: { $ref: reference } } },
    }),
  );
}

it('bundles a historical entry with its shared schema from the same commit', async () => {
  const root = workspace();
  git(root, 'init', '-q');
  writeHistoricalContract(root);
  mkdirSync(join(root, 'shared'));
  const schema = join(root, 'shared', 'body.json');
  writeFileSync(
    schema,
    JSON.stringify({ type: 'object', required: ['postalCode'] }),
  );
  const old = commit(root);
  writeFileSync(
    schema,
    JSON.stringify({
      type: 'object',
      required: ['postalCode', 'deliveryMethod'],
    }),
  );
  installFixtureBundler(root);
  const status = git(root, 'status', '--porcelain');
  const snapshot = resolveGitBaseline(root, old);

  let temporary: string | undefined;
  await withGitBaselineBundle(
    root,
    snapshot,
    { entry: 'contracts/openapi.json' },
    ({ path, identity }) => {
      temporary = path;
      expect(identity).toEqual({
        kind: 'git',
        sha: old,
        entry: 'contracts/openapi.json',
      });
      expect(
        JSON.parse(readFileSync(path, 'utf8')).components.schemas.Body.required,
      ).toEqual(['postalCode']);
    },
  );
  if (temporary === undefined) throw new Error('Baseline was never compared.');
  expect(existsSync(temporary)).toBe(false);
  expect(git(root, 'status', '--porcelain')).toBe(status);
  expect(git(root, 'rev-parse', 'HEAD')).toBe(old);
});

it('requires an artifact when the historical Redocly config declares a plugin', async () => {
  const root = workspace();
  git(root, 'init', '-q');
  writeHistoricalContract(root, './body.json');
  writeFileSync(join(root, 'contracts', 'body.json'), '{"type":"string"}');
  writeFileSync(
    join(root, 'contracts', 'redocly.yaml'),
    'plugins: [./historical.cjs]\n',
  );
  writeFileSync(
    join(root, 'contracts', 'historical.cjs'),
    'throw new Error("historical plugin ran");',
  );
  const snapshot = resolveGitBaseline(root, commit(root));
  installFixtureBundler(root);
  await expect(
    withGitBaselineBundle(
      root,
      snapshot,
      {
        entry: 'contracts/openapi.json',
        redoclyConfig: 'contracts/redocly.yaml',
      },
      () => 'compared',
    ),
  ).rejects.toThrow(/historical.+redocly.yaml.+plugins.+baselineFile/i);
});

it('rejects remote example references before handing historical sources to Redocly', async () => {
  const root = workspace();
  git(root, 'init', '-q');
  writeHistoricalContract(root, './body.json');
  const entry = join(root, 'contracts', 'openapi.json');
  const document = JSON.parse(readFileSync(entry, 'utf8'));
  document.components.examples = {
    greeting: { externalValue: 'https://examples.invalid/greeting.json' },
  };
  writeFileSync(entry, JSON.stringify(document));
  writeFileSync(join(root, 'contracts', 'body.json'), '{"type":"string"}');
  const snapshot = resolveGitBaseline(root, commit(root));

  await expect(
    withGitBaselineBundle(
      root,
      snapshot,
      { entry: 'contracts/openapi.json' },
      () => 'compared',
    ),
  ).rejects.toThrow(/Only local relative.+examples.invalid.+baselineFile/i);
});

it.each(['does-not-exist', '0000000000000000000000000000000000000000'])(
  'reports a missing Git ref %s even in a complete checkout',
  (ref) => {
    const root = workspace();
    git(root, 'init', '-q');
    writeHistoricalContract(root);
    commit(root);
    expect(() => resolveGitBaseline(root, ref)).toThrow(
      /Cannot resolve Git baseline.+git fetch.+baselineFile/i,
    );
  },
);

it.each([
  ['missing.yaml', undefined],
  ['broken.yaml', 'openapi: [unterminated'],
  ['unrelated.yaml', 'message: hello'],
])(
  'rejects invalid baseline artifact %s with a repair hint',
  async (file, bytes) => {
    const root = workspace();
    if (bytes !== undefined) writeFileSync(join(root, file), bytes);
    await expect(
      withFileBaseline(root, file, () => 'compared'),
    ).rejects.toThrow(
      /valid OpenAPI baselineFile.+existing bundled OpenAPI artifact/i,
    );
  },
);

it('never falls back to the working tree for a missing historical reference', async () => {
  const root = workspace();
  git(root, 'init', '-q');
  writeHistoricalContract(root, './missing.json');
  const snapshot = resolveGitBaseline(root, commit(root));
  writeFileSync(join(root, 'contracts', 'missing.json'), '{"type":"string"}');

  await expect(
    withGitBaselineBundle(
      root,
      snapshot,
      { entry: 'contracts/openapi.json' },
      () => 'compared',
    ),
  ).rejects.toThrow(
    /Missing tracked baseline file "contracts\/missing.json".+baselineFile/i,
  );
});
