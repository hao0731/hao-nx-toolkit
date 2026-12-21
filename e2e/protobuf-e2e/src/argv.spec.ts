import { execa } from 'execa';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repository = join(import.meta.dirname, '../../..');
const plugin = '@hao-nx-toolkit/protobuf';
const esVersion = '2.10.1';

it('preserves the executable, working directory and literal arguments of a native TypeScript plugin', async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'toolkit-buf-argv-')),
  );
  const workdir = 'tools/程式 工具';
  const cwd = join(root, workdir);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('NX_') && key !== 'NODE_PATH',
    ),
  );
  Object.assign(env, {
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    NX_NO_CLOUD: 'true',
    NX_SKIP_LOG_GROUPING: 'true',
    FORCE_COLOR: '0',
  });
  const run = (command: string, args: string[], directory = root) =>
    execa(command, args, {
      cwd: directory,
      env,
      extendEnv: false,
      timeout: 120_000,
    });
  const local = createRequire(join(root, 'package.json'));
  const nx = (...args: string[]) =>
    run(process.execPath, [local.resolve('nx/bin/nx.js'), ...args]);
  const generate = (name: string, ...args: string[]) =>
    nx('generate', plugin + ':' + name, '--no-interactive', ...args);
  const writeJson = (file: string, object: unknown) =>
    writeFile(join(root, file), JSON.stringify(object));

  try {
    await run(
      'pnpm',
      ['pack', '--out', join(root, 'protobuf.tgz')],
      join(repository, 'packages/protobuf'),
    );
    await writeJson('nx.json', { analytics: false, neverConnectToCloud: true });
    await writeJson('package.json', {
      name: 'toolkit-buf-argv',
      private: true,
      devDependencies: {
        [plugin]: 'file:./protobuf.tgz',
        nx: process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0',
        '@bufbuild/protoc-gen-es': esVersion,
        '@bufbuild/protobuf': esVersion,
        typescript: '5.9.3',
      },
    });
    await run('npm', ['install', '--no-audit', '--no-fund', '--include=dev']);
    await generate('init', '--skipFormat');
    await generate('contract', '--name=status-api');

    const tsPackage = join(
      root,
      'node_modules/@bufbuild/protoc-gen-es/package.json',
    );
    const metadata = JSON.parse(await readFile(tsPackage, 'utf8'));
    const entry = join(dirname(tsPackage), metadata.bin['protoc-gen-es']);
    const sentinel = join(cwd, 'generated/keep.txt');
    await mkdir(dirname(sentinel), { recursive: true });
    await writeFile(sentinel, 'Do not clean this directory.');
    const wrapper = 'relay 程式.cjs';
    // Observe the invocation at the plugin boundary and forward the real Buf request.
    await writeFile(
      join(cwd, wrapper),
      [
        'const { writeFileSync } = require("node:fs");',
        'const { spawnSync } = require("node:child_process");',
        'const [entry, ...args] = process.argv.slice(2);',
        'writeFileSync("received.json", JSON.stringify({ cwd: process.cwd(), entry, args }));',
        'const result = spawnSync(process.execPath, [entry], { stdio: "inherit" });',
        'if (result.error) throw result.error;',
        'process.exitCode = result.status ?? 1;',
      ].join('\n'),
    );
    const args = [
      'with space',
      '比例 & "|"',
      '$HOME (literal)',
      '%PATH%',
      'last',
    ];
    const template = {
      version: 'v2',
      clean: true,
      plugins: [
        {
          local: [process.execPath, wrapper, entry, ...args],
          out: 'generated',
          opt: ['target=ts'],
        },
      ],
    };
    await writeJson('native.buf.gen.yaml', template);
    await generate(
      'codegen',
      '--contract=status-api',
      '--name=status-ts',
      '--preset=custom',
      '--template=native.buf.gen.yaml',
      '--workingDirectory=' + workdir,
    );

    const project = join(root, 'libs/generated/protobuf/status-ts');
    const generated = join(project, 'generated/api/v1/api_pb.ts');
    for (const target of ['codegen', 'check-generated']) {
      await nx('run', 'status-ts:' + target, '--output-style=static');
      const received = join(cwd, 'received.json');
      expect(JSON.parse(await readFile(received, 'utf8'))).toEqual({
        cwd,
        entry,
        args,
      });
      await rm(received);
      expect(await readFile(sentinel, 'utf8')).toBe(
        'Do not clean this directory.',
      );
      expect(
        JSON.parse(await readFile(join(project, 'buf.gen.yaml'), 'utf8')),
      ).toEqual(template);
    }
    // Also run the direct Node entrypoint documented for either platform.
    await writeFile(
      join(project, 'buf.gen.yaml'),
      JSON.stringify({
        ...template,
        plugins: [
          {
            ...template.plugins[0],
            local: [
              'node',
              '../../node_modules/@bufbuild/protoc-gen-es/bin/protoc-gen-es',
            ],
          },
        ],
      }),
    );
    await nx('run', 'status-ts:check-generated', '--output-style=static');
    expect(await readFile(sentinel, 'utf8')).toBe(
      'Do not clean this directory.',
    );
    expect(await readFile(generated, 'utf8')).toContain(
      'protoc-gen-es v' + esVersion,
    );
    await run(process.execPath, [
      local.resolve('typescript/bin/tsc'),
      '--noEmit',
      '--strict',
      '--module',
      'nodenext',
      generated,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 240_000);
