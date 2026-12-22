import type { ExecutorContext } from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import checkGenerated from '../check-generated/check-generated';
import codegen from './codegen';

const bundle = 'contract/bundle.yaml';
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'asyncapi-template-'));
  for (const directory of ['contract', 'events', 'template']) {
    await mkdir(join(root, directory));
  }
  await writeFile(join(root, bundle), 'asyncapi: 3.0.0\n');
  await writeFile(
    join(root, 'template/parameters.schema.json'),
    JSON.stringify({
      type: 'object',
      additionalProperties: false,
      properties: {},
    }),
  );
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function templateContext() {
  await writeFile(
    join(root, 'events/asyncapi.codegen.json'),
    JSON.stringify({
      mode: 'template',
      generatedMode: 'committed',
      contract: 'contract',
      template: 'template',
    }),
  );
  return {
    root,
    cwd: root,
    isVerbose: false,
    projectName: 'events',
    projectsConfigurations: { version: 2, projects: {} },
    nxJsonConfiguration: { plugins: ['@hao-nx-toolkit/asyncapi'] },
    projectGraph: {
      nodes: {
        events: { name: 'events', type: 'lib', data: { root: 'events' } },
        contract: {
          name: 'contract',
          type: 'lib',
          data: {
            root: 'contract',
            metadata: { asyncapi: { entry: 'asyncapi.yaml' } },
            targets: {
              bundle: {
                executor: '@hao-nx-toolkit/asyncapi:bundle',
                outputs: ['{workspaceRoot}/' + bundle],
              },
            },
          },
        },
      },
      dependencies: {},
    },
  } satisfies ExecutorContext;
}

function trackGeneratedOutput() {
  const options = { cwd: root, stdio: 'pipe' } as const;
  execFileSync('git', ['init', '--quiet'], options);
  execFileSync('git', ['add', 'events/generated'], options);
}

async function writeTemplate(files: Record<string, string>) {
  await writeFile(
    join(root, 'template/template.cjs'),
    'module.exports = () => (' + JSON.stringify(files) + ');',
  );
}

it('preserves single- and multi-dot paths through generation and committed output checks', async () => {
  const context = await templateContext();
  await writeTemplate({
    'events.go': 'package events',
    'orders/events.v1.gen.go': 'package orders',
    'events.gen.java': 'class Events {}',
  });

  await expect(codegen({}, context)).resolves.toEqual({ success: true });
  await expect(
    readFile(join(root, 'events/generated/events.go'), 'utf8'),
  ).resolves.toContain('package events');
  await expect(
    readFile(join(root, 'events/generated/orders/events.v1.gen.go'), 'utf8'),
  ).resolves.toContain('package orders');
  await expect(
    readFile(join(root, 'events/generated/events.gen.java'), 'utf8'),
  ).resolves.toContain('class Events {}');
  trackGeneratedOutput();
  await expect(checkGenerated({}, context)).resolves.toEqual({ success: true });
});

it.each([
  '../events.gen.go',
  '/events.gen.go',
  '.events.go',
  'events..go',
  'events.gen.ts',
  'events.gen.GO',
  'orders.v1/events.gen.go',
  'EVENTS.gen.go',
])(
  'identifies the rejected path %s and preserves previous output',
  async (path) => {
    const context = await templateContext();
    await writeFile(
      join(root, 'template/template.cjs'),
      'module.exports = (bundle) => bundle.files;',
    );
    await writeFile(
      join(root, bundle),
      JSON.stringify({ files: { 'events.go': 'package original' } }),
    );
    await expect(codegen({}, context)).resolves.toEqual({ success: true });
    const original = await readFile(join(root, 'events/generated/events.go'));
    await writeFile(
      join(root, bundle),
      JSON.stringify({
        files: {
          'events.gen.go': 'package replacement',
          [path]: 'package orders',
        },
      }),
    );

    await expect(codegen({}, context)).rejects.toThrow(path);
    await expect(
      readFile(join(root, 'events/generated/events.go')),
    ).resolves.toEqual(original);
    await expect(
      readdir(join(root, 'events/generated'), { recursive: true }),
    ).resolves.toEqual(['events.go']);
  },
);

it('reports the full multi-dot path when tracked output has drifted', async () => {
  const context = await templateContext();
  await writeTemplate({ 'orders/events.v1.gen.go': 'package orders' });
  await expect(codegen({}, context)).resolves.toEqual({ success: true });
  trackGeneratedOutput();

  const file = join(root, 'events/generated/orders/events.v1.gen.go');
  const modified = (await readFile(file, 'utf8')) + '\n// Edited\n';
  await writeFile(file, modified);

  const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    await expect(checkGenerated({}, context)).resolves.toEqual({
      success: false,
    });
    expect(report).toHaveBeenCalledWith(
      expect.stringContaining('Modified: "orders/events.v1.gen.go"'),
    );
    await expect(readFile(file, 'utf8')).resolves.toBe(modified);
  } finally {
    report.mockRestore();
  }
});
