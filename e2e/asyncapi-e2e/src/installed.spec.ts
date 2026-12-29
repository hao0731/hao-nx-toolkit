import { execa, type ExecaChildProcess } from 'execa';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import {
  access,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { delimiter, dirname, join, sep } from 'node:path';

const plugins = ['asyncapi'];
const nxVersion = process.env.TOOLKIT_E2E_NX_VERSION ?? '24.0.0';
const repository = join(import.meta.dirname, '../../..');

const scope = '@hao-nx-toolkit/';
const pluginName = scope + 'asyncapi';
const governanceArgs = [
  'generate',
  pluginName + ':init',
  '--governance',
  '--skipFormat',
  '--no-interactive',
];

type InstalledWorkspace = {
  workspace: string;
  local: NodeRequire;
  run: (
    program: string,
    args: string[],
    cwd?: string,
  ) => ExecaChildProcess<string>;
  nx: (args: string[]) => ExecaChildProcess<string>;
};

async function withInstalledWorkspace(
  installation: 'registry' | 'tarball',
  test: (fixture: InstalledWorkspace) => Promise<void>,
) {
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'toolkit-contracts-')),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith('NX_') && name !== 'NODE_PATH',
    ),
  );
  Object.assign(env, {
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    NX_NO_CLOUD: 'true',
    // Keep nested task lines and cache markers stable on GitHub Actions.
    NX_SKIP_LOG_GROUPING: 'true',
    FORCE_COLOR: '0',
  });
  const run = (program: string, args: string[], cwd = workspace) =>
    execa(program, args, { cwd, env, extendEnv: false, timeout: 120_000 });
  try {
    const dependencies: Record<string, string> = { nx: nxVersion };
    const archive = join(workspace, 'asyncapi.tgz');
    for (const plugin of plugins) {
      await run(
        'pnpm',
        ['pack', '--out', archive],
        join(repository, 'packages', plugin),
      );
      if (installation === 'tarball')
        dependencies[scope + plugin] = 'file:./asyncapi.tgz';
    }
    const manifest = join(workspace, 'package.json');
    await writeFile(
      manifest,
      JSON.stringify({
        name: 'toolkit-contracts-fixture',
        private: true,
        devDependencies: dependencies,
      }),
    );
    const nxJson = join(workspace, 'nx.json');
    await writeFile(
      nxJson,
      JSON.stringify({ analytics: false, neverConnectToCloud: true }),
    );
    const fixture = join(workspace, 'fixture');
    await mkdir(fixture);
    await writeFile(
      join(fixture, 'project.json'),
      JSON.stringify({ name: 'fixture' }),
    );
    await run('npm', ['install', '--no-audit', '--no-fund']);
    const local = createRequire(manifest);
    expect(local('nx/package.json').version).toBe(nxVersion);
    const nx = (args: string[]) =>
      run(process.execPath, [local.resolve('nx/bin/nx.js'), ...args]);
    if (installation === 'registry') {
      const publication = JSON.parse(
        await readFile(
          join(repository, 'packages/asyncapi/package.json'),
          'utf8',
        ),
      );
      await withRegistry(
        await readFile(archive),
        publication,
        async (registry) => {
          await writeFile(
            join(workspace, '.npmrc'),
            `@hao-nx-toolkit:registry=${registry}/\n`,
          );
          await nx([
            'add',
            `${pluginName}@${publication.version}`,
            '--updatePackageScripts=false',
          ]);
        },
      );
    } else {
      const missing = await nx([
        'generate',
        pluginName + ':doctor',
        '--no-interactive',
      ]);
      expect(missing.stdout + missing.stderr).toMatch(
        /Missing @asyncapi\/parser@3\.6\.6/,
      );
      await nx(['generate', pluginName + ':init', '--no-interactive']);
    }

    await test({ workspace, local, run, nx });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

it.each(['registry', 'tarball'] as const)(
  'installs AsyncAPI in a separate workspace via %s',
  (installation) =>
    withInstalledWorkspace(
      installation,
      async ({ workspace, local, run, nx }) => {
        const name = pluginName;
        for (const [tool, version] of Object.entries({
          '@asyncapi/parser': '3.6.6',
          '@asyncapi/bundler': '1.1.1',
          '@asyncapi/diff': '0.6.1',
          '@stoplight/spectral-cli': '6.17.1',
        })) {
          const installed = JSON.parse(
            await readFile(
              join(workspace, 'node_modules', tool, 'package.json'),
              'utf8',
            ),
          );
          expect(installed.version).toBe(version);
        }

        const before = await snapshot(workspace);
        for (let i = 0; i < 2; i++) {
          await nx([...governanceArgs, '--dry-run']);
          expect(await snapshot(workspace)).toBe(before);
        }
        await nx(governanceArgs);
        const configured = await snapshot(workspace);
        await nx(governanceArgs);
        expect(await snapshot(workspace)).toBe(configured);
        const { stdout: doctor } = await nx([
          'generate',
          name + ':doctor',
          '--no-interactive',
        ]);
        expect(doctor).toContain('@asyncapi/parser: 3.6.6');
        expect(doctor).toContain('@asyncapi/diff: 0.6.1');
        expect(doctor).not.toMatch(/^(?:go|javac):/m);
        expect(await snapshot(workspace)).toBe(configured);

        const lock = JSON.parse(
          await readFile(join(workspace, 'package-lock.json'), 'utf8'),
        );
        const installedToolkitPackages = Object.keys(lock.packages).filter(
          (key) => key.startsWith('node_modules/' + scope),
        );
        expect(installedToolkitPackages.sort()).toEqual(
          plugins.map((name) => 'node_modules/' + scope + name).sort(),
        );

        for (const plugin of plugins) {
          const name = scope + plugin;
          expect(local.resolve(name)).toContain(sep + 'node_modules' + sep);
          expect(local(name).createNodesV2).toEqual([
            expect.any(String),
            expect.any(Function),
          ]);
          const symbol = plugin + 'Plugin';
          expect(local(name + '/devkit')[symbol]).toBe(name);
          expect(local(name + '/package.json').peerDependencies.nx).toBe(
            '^23.2.0 || ^24.0.0',
          );
          const packageRoot = dirname(local.resolve(name + '/package.json'));
          for (const asset of [
            'README.md',
            'LICENSE',
            'generators.json',
            'executors.json',
            'dist/index.d.ts',
            'dist/devkit/index.d.ts',
            'dist/config/plugin.schema.json',
          ]) {
            await access(join(packageRoot, asset));
          }
          await nx([
            'generate',
            name + ':init',
            '--skipFormat',
            '--no-interactive',
          ]);
        }
        expect(
          JSON.parse(await readFile(join(workspace, 'nx.json'), 'utf8'))
            .plugins,
        ).toEqual(plugins.map((name) => ({ plugin: scope + name })));
        if (installation === 'registry') {
          await verifyTargetDefaultsBeforeAdoption(workspace, nx, name);
          await nx([
            'generate',
            name + ':contract',
            '--name=events',
            '--no-interactive',
          ]);
          const modelArgs = [
            'generate',
            name + ':models',
            '--name=events-go',
            '--contract=events',
            '--language=go',
            '--package=events',
            '--no-interactive',
          ];
          await verifyRejectedGeneratedDirectory(workspace, nx, modelArgs, [
            'contracts/asyncapi/events/models',
          ]);
          await verifyReservedGeneratedPaths(workspace, nx, modelArgs);
          if (nxVersion.startsWith('24.'))
            await verifyAuthoredReservedOutput(workspace, nx);
          await verifyGeneratedDefaults(workspace, nx, modelArgs);
          await nx([...modelArgs, '--directory=.generated/events-go']);
          await verifyContinuousCodegenRejected(workspace, nx);
          await nx(['run', 'events-go:codegen', '--output-style=static']);
          await verifyBracketedModelRestore(workspace, nx, modelArgs);
          expect(local('@asyncapi/modelina/package.json').version).toBe(
            '5.10.1',
          );
        }
        if (installation === 'tarball') {
          await verifyContracts(workspace, nx, local);
          await verifyModels(workspace, nx, run, local);
          await verifyExecutors(workspace, nx);
          await verifyBundles(workspace, nx, local);
          await verifyCompatibility(workspace, nx, (args) => run('git', args));
          await verifyAddresslessCompatibility(workspace, nx, name);
          await verifyDoctor(workspace, nx);
          await verifyMissingTools(workspace, nx);
          await run(process.execPath, [
            join(repository, 'node_modules/typescript/bin/tsc'),
            '--ignoreConfig',
            '--noEmit',
            '--module',
            'Node16',
            '--skipLibCheck',
            'contract-consumer.cts',
          ]);
        }
        const { stdout } = await nx(['show', 'projects', '--json']);
        expect(JSON.parse(stdout)).toEqual(
          expect.arrayContaining(['fixture', 'asyncapi-governance']),
        );
      },
    ),
  // The tarball path runs model generation, bundling and Git history checks
  // in one workspace. Each individual CLI invocation still has a 120s limit.
  420_000,
);

const shippingDocument = () => ({
  asyncapi: '3.0.0',
  info: { title: 'Shipping events', version: '1.0.0' },
  channels: {
    events: {
      address: 'shipping',
      messages: {
        updated: {
          name: 'ShippingUpdated',
          payload: {
            type: 'object',
            properties: { id: { type: 'string' } },
          },
        },
      },
    },
  },
});

it(
  'reports official compatibility findings for a package-only AsyncAPI contract',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx }) => {
      const name = 'shipping-events';
      const directory = join(workspace, 'contracts/asyncapi', name);
      const entry = join(directory, 'asyncapi.json');
      const projectPath = join(directory, 'package.json');
      const project = {
        name,
        nx: { metadata: { asyncapi: { entry: 'asyncapi.json' } } },
      };
      await mkdir(directory, { recursive: true });
      await writeFile(projectPath, JSON.stringify(project));
      const document = {
        ...shippingDocument(),
        operations: {
          publish: { action: 'send', channel: { $ref: '#/channels/events' } },
        },
      };
      const other = { name: 'Other', payload: { oneOf: [{ type: 'string' }] } };
      Object.assign(document.channels.events.messages, { other });
      await writeFile(entry, JSON.stringify(document));
      await nx(['run', name + ':bundle', '--output-style=static']);
      await cp(
        join(workspace, 'dist/contracts/asyncapi', name, 'asyncapi.yaml'),
        join(workspace, 'archive.yaml'),
      );
      document.channels.events.address = 'shipping-v2';
      document.channels.events.messages.updated.payload.properties.id.type =
        'integer';
      await writeFile(entry, JSON.stringify(document));
      await expect(
        nx([
          'run',
          name + ':breaking',
          '--baselineFile=archive.yaml',
          '--format=json',
          '--reportFile=reports/compatibility.json',
          '--output-style=static',
        ]),
      ).rejects.toThrow();
      const report = JSON.parse(
        await readFile(
          join(
            workspace,
            'reports/compatibility.asyncapi-shipping-events.json',
          ),
          'utf8',
        ),
      );
      expect(report).toMatchObject({
        baseline: { kind: 'artifact', identifier: 'archive.yaml' },
        engine: { name: '@asyncapi/diff', version: '0.6.1' },
        status: 'breaking',
        decision: 'fail',
        success: false,
        findings: expect.arrayContaining([
          expect.objectContaining({
            classification: 'breaking',
            action: 'fail',
            location: '/channels/events/address',
            before: 'shipping',
            after: 'shipping-v2',
          }),
          expect.objectContaining({
            classification: 'breaking',
            nativeClassification: 'unclassified',
            classificationSource: 'payload-analyzer',
            nativeAction: 'edit',
            ruleId: 'payload-type-changed',
            direction: 'send',
            analyzer: {
              name: 'builtin',
              version: '1',
              dialect: 'asyncapi-3.0.0',
            },
            action: 'fail',
            location:
              '/channels/events/messages/updated/payload/properties/id/type',
            before: 'string',
            after: 'integer',
          }),
        ]),
      });

      document.channels.events.address = 'shipping';
      await writeFile(entry, JSON.stringify(document));
      const configPath = join(workspace, 'nx.json');
      const config = JSON.parse(await readFile(configPath, 'utf8'));
      config.plugins[0].options = {
        breaking: {
          payloadAnalyzer: 'none',
          policy: { unclassified: 'error' },
        },
      };
      await writeFile(configPath, JSON.stringify(config));
      const metadata = {
        asyncapi: {
          entry: 'asyncapi.json',
          breaking: {
            policy: { mode: 'warn' },
            overrideFile: undefined as string | undefined,
            payloadAnalyzer: undefined as 'builtin' | undefined,
          },
        },
        asyncapiBreaking: { baselineFile: 'archive.yaml' },
      };
      await writeFile(projectPath, JSON.stringify({ name, nx: { metadata } }));
      const compare = (...args: string[]) =>
        nx([
          'run',
          name + ':breaking',
          '--format=json',
          '--reportFile=reports/compatibility.json',
          '--output-style=static',
          ...args,
        ]);
      const readReport = async () =>
        JSON.parse(
          await readFile(
            join(
              workspace,
              'reports/compatibility.asyncapi-shipping-events.json',
            ),
            'utf8',
          ),
        );
      await expect(compare()).rejects.toThrow();
      expect(await readReport()).toMatchObject({
        baseline: { kind: 'artifact', identifier: 'archive.yaml' },
        status: 'review-required',
        policy: { mode: 'warn', unclassified: 'error' },
        decision: 'fail',
        success: false,
        findings: expect.arrayContaining([
          expect.objectContaining({
            classification: 'unclassified',
            action: 'fail',
          }),
        ]),
      });
      await compare('--policy.unclassified=warn');
      expect(await readReport()).toMatchObject({
        status: 'review-required',
        policy: { mode: 'warn', unclassified: 'warn' },
        decision: 'warn',
        success: true,
        findings: expect.arrayContaining([
          expect.objectContaining({
            classification: 'unclassified',
            action: 'warn',
          }),
        ]),
      });

      metadata.asyncapi.breaking.payloadAnalyzer = 'builtin';
      await writeFile(projectPath, JSON.stringify({ name, nx: { metadata } }));
      await compare();
      expect(await readReport()).toMatchObject({
        status: 'breaking',
        decision: 'warn',
        findings: [
          expect.objectContaining({
            ruleId: 'payload-type-changed',
            action: 'warn',
          }),
        ],
      });
      await expect(compare('--payloadAnalyzer=none')).rejects.toThrow();
      expect(await readReport()).toMatchObject({ status: 'review-required' });
      await expect(compare('--payloadAnalyzer=foreign')).rejects.toThrow(
        /payloadAnalyzer/,
      );
      await expect(
        nx([
          'run',
          name + ':breaking',
          '--payloadAnalyzer=builtin',
          '--policy.mode=enforce',
          '--format=text',
          '--output-style=static',
        ]),
      ).rejects.toThrow(
        /payload-type-changed[^\n]*builtin@1 \(asyncapi-3\.0\.0\) publish send[^\n]*native: unclassified/,
      );

      const unclassified = {
        add: 'unclassified',
        remove: 'unclassified',
        edit: 'unclassified',
      };
      const prefix = '/channels/*/messages/*/payload/properties';
      await writeFile(
        join(workspace, 'payload-rules.json'),
        JSON.stringify({
          [prefix]: unclassified,
          [prefix + '/*']: unclassified,
          [prefix + '/*/type']: unclassified,
        }),
      );
      await expect(
        compare('--overrideFile=payload-rules.json'),
      ).rejects.toThrow();
      expect(await readReport()).toMatchObject({
        status: 'review-required',
        decision: 'fail',
        findings: [
          expect.objectContaining({
            classificationSource: 'override',
            classification: 'unclassified',
          }),
        ],
      });

      other.payload.oneOf[0].type = 'integer';
      await writeFile(entry, JSON.stringify(document));
      await expect(compare()).rejects.toThrow();
      expect(await readReport()).toMatchObject({
        decision: 'fail',
        findings: expect.arrayContaining([
          expect.objectContaining({
            ruleId: 'payload-type-changed',
            classification: 'breaking',
            action: 'warn',
          }),
          expect.objectContaining({
            path: '/channels/events/messages/other/payload/oneOf/0/type',
            classification: 'unclassified',
            action: 'fail',
          }),
        ]),
      });
      await writeFile(join(workspace, 'invalid.yaml'), 'asyncapi: [');
      await expect(
        compare('--baselineFile=invalid.yaml', '--policy.mode=warn'),
      ).rejects.toThrow(/invalid\.yaml/);
      expect(await readReport()).toMatchObject({
        status: 'error',
        decision: 'fail',
        success: false,
      });
      other.payload.oneOf[0].type = 'string';
      metadata.asyncapi.breaking.payloadAnalyzer = undefined;

      // Compare the same address edit with a project-relative native override.
      document.channels.events.address = 'shipping-v2';
      await writeFile(entry, JSON.stringify(document));
      config.plugins[0].options.breaking.overrideFile = 'native-rules.json';
      await writeFile(configPath, JSON.stringify(config));
      const rules = {
        '/channels/*/address': {
          add: 'non-breaking',
          remove: 'breaking',
          edit: 'non-breaking',
        },
      };
      await writeFile(join(workspace, 'native-rules.json'), 'not JSON');
      await writeFile(
        join(dirname(entry), 'native-rules.json'),
        JSON.stringify(rules),
      );
      metadata.asyncapi.breaking.overrideFile = 'native-rules.json';
      await writeFile(projectPath, JSON.stringify({ name, nx: { metadata } }));
      await compare('--policy.unclassified=warn');
      expect(await readReport()).toMatchObject({
        status: 'review-required',
        decision: 'warn',
        success: true,
        findings: expect.arrayContaining([
          expect.objectContaining({
            classification: 'non-breaking',
            action: 'pass',
            location: '/channels/events/address',
          }),
          expect.objectContaining({
            classification: 'unclassified',
            action: 'warn',
            location:
              '/channels/events/messages/updated/payload/properties/id/type',
          }),
        ]),
      });
      await expect(
        compare(
          '--policy.unclassified=warn',
          '--overrideFile=native-rules.json',
        ),
      ).rejects.toThrow(/Invalid AsyncAPI overrideFile.*native-rules.json/);
      expect(await readReport()).toMatchObject({
        status: 'error',
        decision: 'fail',
        success: false,
      });

      await writeFile(
        join(workspace, 'native-rules.json'),
        JSON.stringify({
          '/channels/*/address': {
            ...rules['/channels/*/address'],
            edit: 'ignored',
          },
        }),
      );
      await expect(
        compare(
          '--policy.unclassified=warn',
          '--overrideFile=native-rules.json',
        ),
      ).rejects.toThrow(/must define add, remove and edit/);

      const templated = () =>
        nx([
          'run',
          name + ':breaking',
          '--baselineFile=archive.yaml',
          '--policy.unclassified=warn',
          '--format=json',
          '--reportFile={projectRoot}/reports/{protocol}/{projectName}.json',
          '--output-style=static',
        ]);
      await templated();
      const templatedPath = join(directory, 'reports/asyncapi', name + '.json');
      expect(JSON.parse(await readFile(templatedPath, 'utf8'))).toMatchObject({
        protocol: 'asyncapi',
        project: name,
        status: 'review-required',
        decision: 'warn',
        success: true,
      });
      const unrelated = '{"kind":"release notes"}';
      await writeFile(templatedPath, unrelated);
      const blocked = templated();
      await expect(blocked).rejects.toThrow(/reportFile.*already exists/);
      await expect(blocked).rejects.toMatchObject({
        stdout: expect.stringContaining('"status": "error"'),
      });
      await expect(blocked).rejects.toMatchObject({
        stdout: expect.stringContaining('"success": false'),
      });
      expect(await readFile(templatedPath, 'utf8')).toBe(unrelated);
    }),
  120_000,
);

it(
  'passes a compatible send with anonymous schema renumbering outside its selection',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx }) => {
      const name = 'shipping-events';
      const directory = join(workspace, 'contracts/asyncapi', name);
      const entry = join(directory, 'asyncapi.json');
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, 'package.json'),
        JSON.stringify({
          name,
          nx: { metadata: { asyncapi: { entry: 'asyncapi.json' } } },
        }),
      );
      const reply = {
        channel: { $ref: '#/channels/answers' },
        messages: [{ $ref: '#/channels/answers/messages/acknowledged' }],
      };
      const document = {
        ...shippingDocument(),
        operations: {
          publish: {
            action: 'send',
            channel: { $ref: '#/channels/events' },
            messages: [{ $ref: '#/channels/events/messages/updated' }],
            reply,
          },
        },
        components: {
          messageTraits: {
            Trace: {
              headers: {
                type: 'object',
                properties: { traceId: { type: 'string' } },
              },
            },
          },
          schemas: {
            Spare: {
              type: 'object',
              properties: { flag: { type: 'boolean' } },
            },
          },
        },
      };
      Object.assign(document.channels, {
        answers: {
          address: 'shipping-answers',
          messages: {
            acknowledged: {
              name: 'Acknowledged',
              payload: { type: 'string' },
            },
          },
        },
      });
      Object.assign(document.channels.events.messages, {
        other: {
          name: 'Other',
          payload: { oneOf: [{ type: 'string' }] },
          traits: [{ $ref: '#/components/messageTraits/Trace' }],
        },
      });
      await writeFile(entry, JSON.stringify(document));
      await nx(['run', name + ':bundle', '--output-style=static']);
      await cp(
        join(workspace, 'dist/contracts/asyncapi', name, 'asyncapi.yaml'),
        join(workspace, 'archive.yaml'),
      );
      Object.assign(
        document.channels.events.messages.updated.payload.properties,
        {
          note: { type: 'string' },
        },
      );
      await writeFile(entry, JSON.stringify(document));
      const compare = (...options: string[]) =>
        nx([
          'run',
          name + ':breaking',
          '--baselineFile=archive.yaml',
          '--format=json',
          '--reportFile=reports/{protocol}/{projectName}.json',
          '--output-style=static',
          ...options,
        ]);
      const readReport = async () =>
        JSON.parse(
          await readFile(
            join(workspace, 'reports/asyncapi', name + '.json'),
            'utf8',
          ),
        );
      const metadataPaths = [
        '/channels/events/messages/other/payload/oneOf/0/x-parser-schema-id',
        '/components/schemas/Spare/properties/flag/x-parser-schema-id',
        '/operations/publish/reply/messages/0/payload/x-parser-schema-id',
        '/operations/publish/reply/channel/messages/acknowledged/payload/x-parser-schema-id',
        '/components/messageTraits/Trace/headers/properties/traceId/x-parser-schema-id',
      ];
      await compare();
      const report = await readReport();
      expect(report).toMatchObject({
        status: 'pass',
        decision: 'pass',
        findings: expect.arrayContaining([
          expect.objectContaining({
            path: '/channels/events/messages/updated/payload/properties/note',
            classification: 'non-breaking',
            classificationSource: 'payload-analyzer',
            operation: 'publish',
            direction: 'send',
          }),
          ...metadataPaths.map((path) =>
            expect.objectContaining({
              path,
              classification: 'non-breaking',
              classificationSource: 'payload-analyzer',
              nativeClassification: 'unclassified',
              nativeAction: 'edit',
              ruleId: 'parser-schema-id-renumbered',
              before: expect.stringMatching(/^<anonymous-schema-\d+>$/),
              after: expect.stringMatching(/^<anonymous-schema-\d+>$/),
            }),
          ),
        ]),
      });

      await expect(compare('--payloadAnalyzer=none')).rejects.toThrow();
      expect(await readReport()).toMatchObject({
        decision: 'fail',
        findings: expect.arrayContaining(
          metadataPaths.map((path) =>
            expect.objectContaining({
              path,
              classification: 'unclassified',
              classificationSource: 'native',
            }),
          ),
        ),
      });

      await writeFile(
        join(workspace, 'override.json'),
        JSON.stringify({
          '/channels/*/messages/*/payload/x-parser-schema-id': {
            add: 'unclassified',
            remove: 'unclassified',
            edit: 'unclassified',
          },
        }),
      );
      await expect(compare('--overrideFile=override.json')).rejects.toThrow();
      expect(await readReport()).toMatchObject({
        decision: 'fail',
        findings: expect.arrayContaining([
          expect.objectContaining({
            path: '/channels/events/messages/other/payload/x-parser-schema-id',
            classification: 'unclassified',
            classificationSource: 'override',
          }),
        ]),
      });
    }),
  420_000,
);

it(
  'scopes installed component overrides to the referenced schema occurrences',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx }) => {
      const name = 'order-events';
      const directory = join(workspace, 'contracts/asyncapi', name);
      const entry = join(directory, 'asyncapi.json');
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, 'package.json'),
        JSON.stringify({
          name,
          nx: { metadata: { asyncapi: { entry: 'asyncapi.json' } } },
        }),
      );
      const schemaRef = (schema: string) => ({
        $ref: '#/components/schemas/' + schema,
      });
      const document = {
        asyncapi: '3.0.0',
        info: { title: 'Order events', version: '1.0.0' },
        channels: {
          orders: {
            address: 'orders',
            messages: {
              done: { name: 'OrderDone', payload: schemaRef('Wrapper') },
            },
          },
          public: {
            address: 'public',
            messages: {
              event: { name: 'PublicEvent', payload: schemaRef('Emit') },
            },
          },
        },
        operations: {
          consume: {
            action: 'receive',
            channel: { $ref: '#/channels/orders' },
            messages: [{ $ref: '#/channels/orders/messages/done' }],
          },
          emit: {
            action: 'send',
            channel: { $ref: '#/channels/public' },
            messages: [{ $ref: '#/channels/public/messages/event' }],
          },
        },
        components: {
          schemas: {
            Id: { type: 'string' },
            Done: { type: 'object', properties: { orderId: schemaRef('Id') } },
            Emit: { type: 'object', properties: { eventId: schemaRef('Id') } },
            Wrapper: {
              type: 'object',
              properties: {
                first: schemaRef('Done'),
                list: { type: 'array', items: schemaRef('Done') },
                backup: schemaRef('Id'),
              },
            },
          },
        },
      };
      await writeFile(entry, JSON.stringify(document));
      await nx(['run', name + ':bundle', '--output-style=static']);
      await cp(
        join(workspace, 'dist/contracts/asyncapi', name, 'asyncapi.yaml'),
        join(workspace, 'archive.yaml'),
      );
      document.components.schemas.Id.type = 'integer';
      await writeFile(entry, JSON.stringify(document));

      const compare = async (paths: string[]) => {
        const rule = {
          add: 'non-breaking',
          remove: 'non-breaking',
          edit: 'non-breaking',
        };
        await writeFile(
          join(workspace, 'rules.json'),
          JSON.stringify(Object.fromEntries(paths.map((path) => [path, rule]))),
        );
        return nx([
          'run',
          name + ':breaking',
          '--baselineFile=archive.yaml',
          '--overrideFile=rules.json',
          '--format=json',
          '--reportFile=reports/{protocol}/{projectName}.json',
          '--output-style=static',
        ]);
      };
      const readReport = async () =>
        JSON.parse(
          await readFile(
            join(workspace, 'reports/asyncapi', name + '.json'),
            'utf8',
          ),
        );
      const nested = '/components/schemas/Done/properties/orderId/type';
      await expect(
        compare([
          '/components/schemas',
          '/components/schemas/Done',
          '/components/schemas/Done/properties',
          '/components/schemas/Done/properties/orderId',
          nested,
        ]),
      ).rejects.toMatchObject({ exitCode: 1 });
      const receiveOverride = (schemaPath: string) => ({
        path: nested,
        schemaPath,
        operation: 'consume',
        direction: 'receive',
        classification: 'non-breaking',
        classificationSource: 'override',
        nativeAction: 'edit',
        action: 'pass',
      });
      const report = await readReport();
      expect(report).toMatchObject({ decision: 'fail', success: false });
      expect(report.findings).toHaveLength(4);
      expect(report.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining(
            receiveOverride('/properties/first/properties/orderId/type'),
          ),
          expect.objectContaining(
            receiveOverride('/properties/list/items/properties/orderId/type'),
          ),
          expect.objectContaining({
            path: '/channels/orders/messages/done/payload/properties/backup/type',
            operation: 'consume',
            direction: 'receive',
            classification: 'breaking',
            classificationSource: 'payload-analyzer',
            nativeAction: 'edit',
            action: 'fail',
          }),
          expect.objectContaining({
            path: '/channels/public/messages/event/payload/properties/eventId/type',
            operation: 'emit',
            direction: 'send',
            classification: 'breaking',
            classificationSource: 'payload-analyzer',
            nativeAction: 'edit',
            action: 'fail',
          }),
        ]),
      );

      const shared = '/components/schemas/Id/type';
      await compare(['/components/schemas', '/components/schemas/Id', shared]);
      const sharedReport = await readReport();
      const sharedOverride = (schemaPath: string) => ({
        ...receiveOverride(schemaPath),
        path: shared,
      });
      expect(sharedReport).toMatchObject({ decision: 'pass', success: true });
      expect(sharedReport.findings).toHaveLength(4);
      expect(sharedReport.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining(
            sharedOverride('/properties/first/properties/orderId/type'),
          ),
          expect.objectContaining(
            sharedOverride('/properties/list/items/properties/orderId/type'),
          ),
          expect.objectContaining(sharedOverride('/properties/backup/type')),
          expect.objectContaining({
            ...sharedOverride('/properties/eventId/type'),
            operation: 'emit',
            direction: 'send',
          }),
        ]),
      );
    }),
  420_000,
);

it.each([
  'schema alias',
  'message alias',
  'same-channel message alias',
  'inline schema pointer',
  'nested message payload pointer',
] as const)(
  'scopes an installed component override through the reference path (%s)',
  (kind) =>
    withInstalledWorkspace('tarball', async ({ workspace, nx }) => {
      const name = 'alias-events';
      const directory = join(workspace, 'contracts/asyncapi', name);
      const entry = join(directory, 'asyncapi.json');
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, 'package.json'),
        JSON.stringify({
          name,
          nx: { metadata: { asyncapi: { entry: 'asyncapi.json' } } },
        }),
      );
      const ref = (path: string) => ({ $ref: '#' + path });
      const id = { type: 'string' };
      const schema = '/components/schemas/';
      const message = '/components/messages/';
      const nested = schema + 'Done/properties/orderId';
      const messageAlias = {
        orders: ref(message + 'Done'),
        events: ref(message + 'Base'),
        components: {
          messages: { Base: { payload: id }, Done: ref(message + 'Base') },
        },
        override: message + 'Done/payload/type',
        shared: message + 'Base/payload/type',
      };
      const { orders, events, components, override, shared } = {
        'schema alias': {
          orders: { payload: ref(schema + 'Done') },
          events: { payload: ref(schema + 'Id') },
          components: { schemas: { Id: id, Done: ref(schema + 'Id') } },
          override: schema + 'Done/type',
          shared: schema + 'Id/type',
        },
        'message alias': messageAlias,
        'same-channel message alias': messageAlias,
        'nested message payload pointer': {
          orders: ref(message + 'Done'),
          events: {
            payload: {
              type: 'object',
              properties: {
                statuses: {
                  type: 'array',
                  items: ref(message + 'Done/payload'),
                },
              },
            },
          },
          components: { messages: { Done: { payload: id } } },
          override: '/channels/orders/messages/done/payload/type',
          shared: message + 'Done/payload/type',
        },
        'inline schema pointer': {
          orders: { payload: ref(schema + 'Done') },
          events: { payload: ref(nested) },
          components: {
            schemas: {
              Done: { type: 'object', properties: { orderId: id } },
            },
          },
          override: nested + '/type',
          shared: nested + '/type',
        },
      }[kind];
      const sameChannel = kind === 'same-channel message alias';
      const emitChannel = sameChannel ? '/channels/orders' : '/channels/public';
      const document = {
        asyncapi: '3.0.0',
        info: { title: 'Alias events', version: '1.0.0' },
        channels: {
          orders: {
            address: 'orders',
            messages: sameChannel
              ? { done: orders, event: events }
              : { done: orders },
          },
          ...(sameChannel
            ? {}
            : { public: { address: 'public', messages: { event: events } } }),
        },
        operations: {
          consume: {
            action: 'receive',
            channel: ref('/channels/orders'),
            messages: [ref('/channels/orders/messages/done')],
          },
          emit: {
            action: 'send',
            channel: ref(emitChannel),
            messages: [ref(emitChannel + '/messages/event')],
          },
        },
        components,
      };
      await writeFile(entry, JSON.stringify(document));
      await nx(['run', name + ':bundle', '--output-style=static']);
      await cp(
        join(workspace, 'dist/contracts/asyncapi', name, 'asyncapi.yaml'),
        join(workspace, 'alias-baseline.yaml'),
      );
      id.type = 'integer';
      await writeFile(entry, JSON.stringify(document));

      const rule = {
        add: 'non-breaking',
        remove: 'non-breaking',
        edit: 'non-breaking',
      };
      const compare = async (path: string, ...options: string[]) => {
        const parts = path.split('/');
        await writeFile(
          join(workspace, 'alias-rules.json'),
          JSON.stringify(
            Object.fromEntries(
              parts
                .slice(2)
                .map((_, index) => [parts.slice(0, index + 3).join('/'), rule]),
            ),
          ),
        );
        return nx([
          'run',
          name + ':breaking',
          '--baselineFile=alias-baseline.yaml',
          '--overrideFile=alias-rules.json',
          '--format=json',
          '--reportFile=reports/{protocol}/{projectName}.json',
          '--output-style=static',
          ...options,
        ]);
      };
      const readReport = async () =>
        JSON.parse(
          await readFile(
            join(workspace, 'reports/asyncapi', name + '.json'),
            'utf8',
          ),
        );
      const overrideFinding = (path: string) => ({
        path,
        classification: 'non-breaking',
        classificationSource: 'override',
        nativeClassification: 'unclassified',
        before: 'string',
        after: 'integer',
      });
      const publicPath =
        emitChannel +
        '/messages/event/payload' +
        (kind === 'nested message payload pointer'
          ? '/properties/statuses/items/type'
          : '/type');
      const localOverrides = sameChannel
        ? [
            override,
            '/channels/orders/messages/done/payload/type',
            '/operations/consume/messages/0/payload/type',
          ]
        : [override];
      if (kind !== 'inline schema pointer') {
        for (const localOverride of localOverrides) {
          await expect(compare(localOverride)).rejects.toMatchObject({
            exitCode: 1,
          });
          expect(await readReport()).toMatchObject({
            decision: 'fail',
            findings: [
              overrideFinding(localOverride),
              {
                path: publicPath,
                operation: 'emit',
                classification: 'breaking',
                classificationSource: 'payload-analyzer',
                nativeClassification: 'unclassified',
                nativeEdits: expect.arrayContaining([
                  expect.objectContaining({ path: localOverride }),
                  expect.objectContaining({ path: shared }),
                ]),
              },
            ],
          });
        }
      }
      await compare(shared);
      expect(await readReport()).toMatchObject({
        decision: 'pass',
        findings: [
          {
            ...overrideFinding(shared),
            operation: 'consume',
            direction: 'receive',
            action: 'pass',
          },
          {
            ...overrideFinding(shared),
            operation: 'emit',
            direction: 'send',
            action: 'pass',
          },
        ],
      });
      if (
        kind === 'schema alias' ||
        kind === 'nested message payload pointer' ||
        sameChannel
      ) {
        await expect(
          compare(override, '--payloadAnalyzer=none'),
        ).rejects.toMatchObject({ exitCode: 1 });
        const report = await readReport();
        expect(report).toMatchObject({
          decision: 'fail',
          findings: expect.arrayContaining([
            expect.objectContaining(overrideFinding(override)),
            expect.objectContaining({
              path: publicPath,
              classification: 'unclassified',
              classificationSource: 'native',
            }),
          ]),
        });
        expect(report.findings).not.toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              classificationSource: 'payload-analyzer',
            }),
          ]),
        );
      }
    }),
  120_000,
);

it(
  'reconciles shared payload edits for selected operations across Git, artifacts and a verified rename',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx, run, local }) => {
      const project = 'shared-events';
      const directory = 'contracts/asyncapi/' + project;
      const entry = join(workspace, directory, 'asyncapi.json');
      const projectPath = join(workspace, directory, 'project.json');
      await nx(governanceArgs);
      await nx([
        'generate',
        pluginName + ':contract',
        '--name=' + project,
        '--format=json',
        '--no-interactive',
      ]);
      const channel = { $ref: '#/channels/events' };
      const selects = (name: string) => [
        { $ref: '#/channels/events/messages/' + name },
      ];
      const values = ['published'];
      const document = {
        asyncapi: '3.0.0',
        info: { title: 'Shared events', version: '1.0.0' },
        channels: {
          events: {
            address: 'shared-events',
            messages: {
              shared: { $ref: '#/components/messages/Shared' },
              other: { name: 'Other', payload: { type: 'boolean' } },
            },
          },
        },
        operations: {
          publish: { action: 'send', channel, messages: selects('shared') },
          consume: { action: 'receive', channel, messages: selects('shared') },
          skip: { action: 'send', channel, messages: selects('other') },
        },
        components: {
          messages: {
            Shared: {
              name: 'Shared',
              payload: { $ref: '#/components/schemas/Payload' },
            },
          },
          schemas: {
            Payload: {
              type: 'object',
              properties: { 'note/type~': { type: 'string', enum: values } },
            },
          },
        },
      };
      await writeFile(entry, JSON.stringify(document));
      await nx(['run', project + ':bundle']);
      await cp(
        join(workspace, 'dist/contracts/asyncapi', project, 'asyncapi.yaml'),
        join(workspace, 'archived.yaml'),
      );
      const flattened = await local('@asyncapi/bundler')([entry]);
      await writeFile(join(workspace, 'flattened.yaml'), flattened.yml());
      const git = (args: string[]) => run('git', args);
      await git(['init', '-q']);
      await git(['add', 'nx.json', directory]);
      await git([
        '-c',
        'user.name=Contract Fixture',
        '-c',
        'user.email=fixture@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        'Enroll shared event contract',
      ]);
      const base = (await git(['rev-parse', 'HEAD'])).stdout;
      values.push('draft');
      await writeFile(entry, JSON.stringify(document));

      async function verify(name: string, target: string, baseline: string) {
        await expect(
          nx([
            'run',
            name + ':' + target,
            baseline,
            '--format=json',
            '--output-style=static',
            '--reportFile=reports/{protocol}/{projectName}.json',
          ]),
        ).rejects.toThrow();
        const report = JSON.parse(
          await readFile(
            join(workspace, 'reports/asyncapi', name + '.json'),
            'utf8',
          ),
        );
        expect(report).toMatchObject({
          status: 'breaking',
          decision: 'fail',
          success: false,
        });
        expect(
          report.findings,
          JSON.stringify(
            report.findings.map(
              (finding: { path: string; classification: string }) => [
                finding.path,
                finding.classification,
              ],
            ),
          ),
        ).toHaveLength(2);
        expect(report.findings).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              operation: 'publish',
              direction: 'send',
              classification: 'breaking',
              action: 'fail',
            }),
            expect.objectContaining({
              operation: 'consume',
              direction: 'receive',
              classification: 'non-breaking',
              action: 'pass',
            }),
          ]),
        );
        for (const finding of report.findings) {
          expect(finding).toMatchObject({
            schemaPath: '/properties/note~1type~0/enum',
            ruleId: 'payload-enum-changed',
            nativeEdits: expect.arrayContaining([
              expect.objectContaining({
                path: '/components/schemas/Payload/properties/note~1type~0/enum/1',
              }),
              expect.objectContaining({
                path: '/operations/skip/channel/messages/shared/payload/properties/note~1type~0/enum/1',
              }),
            ]),
          });
        }
      }

      await verify(project, 'breaking', '--against=' + base);
      await verify(project, 'breaking', '--baselineFile=archived.yaml');

      await expect(
        nx([
          'run',
          project + ':breaking',
          '--baselineFile=flattened.yaml',
          '--format=json',
          '--output-style=static',
        ]),
      ).rejects.toMatchObject({
        stdout: expect.stringContaining('"classification": "unclassified"'),
      });

      const renamed = 'renamed-shared-events';
      const contract = JSON.parse(await readFile(projectPath, 'utf8'));
      await writeFile(
        projectPath,
        JSON.stringify({ ...contract, name: renamed }),
      );
      const nxPath = join(workspace, 'nx.json');
      const config = JSON.parse(await readFile(nxPath, 'utf8'));
      config.plugins[0].options = {
        breaking: { renames: { [project]: renamed } },
      };
      await writeFile(nxPath, JSON.stringify(config));
      await verify(
        'asyncapi-governance',
        'check-deletions',
        '--against=' + base,
      );
    }),
  120_000,
);

it(
  'applies Git compatibility policy and native rules to a declared AsyncAPI rename',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx, run }) => {
      await nx(governanceArgs);
      const internal = 'internal-events';
      const publicApi = 'public-events';
      const contractRoot = (name: string) => 'contracts/asyncapi/' + name;
      const entry = (name: string) =>
        join(workspace, contractRoot(name), 'asyncapi.json');
      const document = shippingDocument();
      for (const name of [internal, publicApi]) {
        await nx([
          'generate',
          pluginName + ':contract',
          '--name=' + name,
          '--format=json',
          '--no-interactive',
        ]);
        await writeFile(entry(name), JSON.stringify(document));
      }
      const projectPath = join(
        workspace,
        contractRoot(internal),
        'project.json',
      );
      const project = JSON.parse(await readFile(projectPath, 'utf8'));
      const pattern = '/channels/*/address';
      const rulesFile = 'native-rules.json';
      const addressRule = {
        add: 'non-breaking',
        remove: 'breaking',
        edit: 'breaking',
      };
      project.metadata.asyncapi.breaking = { overrideFile: rulesFile };
      await writeFile(projectPath, JSON.stringify(project));
      const originalRules = join(workspace, contractRoot(internal), rulesFile);
      const git = (args: string[]) => run('git', args);
      const commit = (message: string) =>
        git([
          '-c',
          'user.name=Contract Fixture',
          '-c',
          'user.email=fixture@example.com',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-qm',
          message,
        ]);
      await git(['init', '-q']);
      await git([
        'add',
        'nx.json',
        contractRoot(internal),
        contractRoot(publicApi),
      ]);
      await commit('Enroll contracts with an untracked rule file');
      const missingRulesBaseline = (await git(['rev-parse', 'HEAD'])).stdout;
      await writeFile(
        originalRules,
        JSON.stringify({ [pattern]: addressRule }),
      );
      await git(['add', contractRoot(internal) + '/' + rulesFile]);
      await commit('Publish the override rules');
      const base = (await git(['rev-parse', 'HEAD'])).stdout;
      project.metadata.asyncapi.breaking.policy = { mode: 'warn' };
      await writeFile(projectPath, JSON.stringify(project));
      document.channels.events.address = 'shipping-v2';
      for (const name of [internal, publicApi])
        await writeFile(entry(name), JSON.stringify(document));
      const reportArgs = [
        '--format=json',
        '--reportFile=reports/{protocol}/{projectName}.json',
        '--output-style=static',
      ];
      const against = '--against=' + base;
      const compare = (name: string, ...options: string[]) =>
        nx(['run', name + ':breaking', against, ...reportArgs, ...options]);
      const readReport = async (name: string) =>
        JSON.parse(
          await readFile(
            join(workspace, 'reports/asyncapi', name + '.json'),
            'utf8',
          ),
        );
      await expect(compare(publicApi)).rejects.toThrow();
      await compare(internal);
      for (const [name, action, success] of [
        [publicApi, 'fail', false],
        [internal, 'warn', true],
      ] as const) {
        expect(await readReport(name)).toMatchObject({
          baseline: { kind: 'git', identifier: base },
          status: 'breaking',
          decision: action,
          success,
          findings: [
            expect.objectContaining({
              classification: 'breaking',
              action,
              location: '/channels/events/address',
            }),
          ],
        });
      }

      await expect(
        nx([
          'run',
          internal + ':breaking',
          against,
          '--policy.source=baseline',
          ...reportArgs,
        ]),
      ).rejects.toMatchObject({ exitCode: 1 });
      expect(await readReport(internal)).toMatchObject({
        status: 'breaking',
        decision: 'fail',
        success: false,
        policy: { source: 'baseline', mode: 'enforce', unclassified: 'error' },
        policyOrigin: {
          revision: base,
          project: internal,
          fields: { mode: 'default', unclassified: 'default' },
        },
      });

      await writeFile(
        originalRules,
        JSON.stringify({ [pattern]: { ...addressRule, edit: 'non-breaking' } }),
      );
      document.channels.events.messages.updated.payload.properties.id.type =
        'integer';
      await writeFile(entry(internal), JSON.stringify(document));
      await expect(compare(internal)).rejects.toMatchObject({ exitCode: 1 });
      const ruleReview = {
        ruleId: 'override-rule-changed',
        classification: 'review-required',
        action: 'fail',
        before: 'breaking',
        after: 'non-breaking',
      };
      const expected = [
        expect.objectContaining({
          classification: 'non-breaking',
          action: 'pass',
          path: '/channels/events/address',
        }),
        expect.objectContaining({
          classification: 'unclassified',
          action: 'warn',
          path: '/channels/events/messages/updated/payload/properties/id/type',
        }),
      ];
      expect(await readReport(internal)).toMatchObject({
        status: 'review-required',
        decision: 'fail',
        findings: expect.arrayContaining([
          ...expected,
          expect.objectContaining({
            ...ruleReview,
            project: internal,
            message: expect.stringContaining(pattern),
          }),
        ]),
      });

      project.name = 'renamed-events';
      await writeFile(projectPath, JSON.stringify(project));
      await rename(
        join(workspace, contractRoot(internal)),
        join(workspace, contractRoot(project.name)),
      );
      const configPath = join(workspace, 'nx.json');
      const config = JSON.parse(await readFile(configPath, 'utf8'));
      config.plugins[0].options = {
        breaking: { renames: { [internal]: project.name } },
      };
      await writeFile(configPath, JSON.stringify(config));
      const check = (...args: string[]) =>
        nx([
          'run',
          'asyncapi-governance:check-deletions',
          against,
          ...reportArgs,
          ...args,
        ]);
      const renameReview = expect.objectContaining({
        ...ruleReview,
        project: project.name,
        message: expect.stringMatching(
          new RegExp(
            `${internal}.*${project.name}.*${base}.*address.*historical version unavailable.*builtin.*version 1`,
          ),
        ),
      });
      await expect(check()).rejects.toMatchObject({ exitCode: 1 });
      expect(await readReport('asyncapi-governance')).toMatchObject({
        status: 'review-required',
        decision: 'fail',
        findings: expect.arrayContaining([...expected, renameReview]),
      });
      await expect(compare(project.name)).rejects.toMatchObject({
        exitCode: 1,
      });
      expect(await readReport(project.name)).toMatchObject({
        decision: 'fail',
        findings: expect.arrayContaining([...expected, renameReview]),
      });
      await expect(check('--policy.source=baseline')).rejects.toMatchObject({
        exitCode: 1,
      });
      const policy = {
        source: 'baseline',
        mode: 'enforce',
        unclassified: 'error',
      };
      const policyOrigin = {
        revision: base,
        project: internal,
        fields: { mode: 'default', unclassified: 'default' },
      };
      expect(await readReport('asyncapi-governance')).toMatchObject({
        status: 'review-required',
        decision: 'fail',
        projectPolicies: [{ project: project.name, policy, policyOrigin }],
        findings: expect.arrayContaining([
          expect.objectContaining({
            action: 'fail',
            classification: 'unclassified',
            project: project.name,
            policy,
            policyOrigin,
          }),
        ]),
      });
      await expect(
        compare(
          project.name,
          '--policy.source=baseline',
          '--baselineEntry=' + contractRoot(internal) + '/asyncapi.json',
        ),
      ).rejects.toMatchObject({ exitCode: 1 });
      expect(await readReport(project.name)).toMatchObject({
        project: project.name,
        policy,
        policyOrigin,
        decision: 'fail',
      });
      await expect(
        nx([
          'run',
          project.name + ':breaking',
          against,
          '--policy.source=baseline',
          '--baselineEntry=' + contractRoot(publicApi) + '/asyncapi.json',
          '--output-style=static',
        ]),
      ).rejects.toThrow(
        'baselineEntry must match the historical AsyncAPI project entry',
      );
      const currentRules = join(
        workspace,
        contractRoot(project.name),
        rulesFile,
      );
      await writeFile(
        currentRules,
        JSON.stringify(
          {
            [pattern]: {
              edit: addressRule.edit,
              remove: addressRule.remove,
              add: addressRule.add,
            },
          },
          null,
          2,
        ) + '\n',
      );
      await check();
      const reformatted = await readReport('asyncapi-governance');
      expect(reformatted).toMatchObject({ success: true, decision: 'warn' });
      expect(reformatted.findings).toHaveLength(2);
      expect(reformatted.findings).toEqual(
        expect.arrayContaining([
          expected[1],
          expect.objectContaining({
            path: '/channels/events/address',
            classification: 'breaking',
            action: 'warn',
          }),
        ]),
      );

      await writeFile(currentRules, '{}');
      await expect(check()).rejects.toMatchObject({ exitCode: 1 });
      expect(await readReport('asyncapi-governance')).toMatchObject({
        status: 'breaking',
        decision: 'fail',
        findings: expect.arrayContaining([
          expect.objectContaining({
            ...ruleReview,
            after: null,
            message: expect.stringContaining(pattern),
            project: project.name,
          }),
        ]),
      });

      await writeFile(currentRules, '[]');
      await expect(check()).rejects.toThrow(
        /Invalid AsyncAPI overrideFile.*Expected a JSON object/,
      );
      await rm(currentRules);
      await expect(check()).rejects.toThrow(
        /Invalid AsyncAPI overrideFile.*does not exist/,
      );
      expect(await readReport('asyncapi-governance')).toMatchObject({
        status: 'error',
        decision: 'fail',
      });
      await writeFile(currentRules, JSON.stringify({ [pattern]: addressRule }));
      await expect(
        nx([
          'run',
          'asyncapi-governance:check-deletions',
          '--against=' + missingRulesBaseline,
          ...reportArgs,
        ]),
      ).rejects.toThrow(/Invalid historical AsyncAPI settings.*overrideFile/);
      expect(await readReport('asyncapi-governance')).toMatchObject({
        baseline: { kind: 'git', identifier: missingRulesBaseline },
        status: 'error',
        decision: 'fail',
      });
      await rm(join(workspace, contractRoot(publicApi)), { recursive: true });
      await expect(check('--policy.mode=warn')).rejects.toThrow(
        'contract-removed',
      );
    }),
  120_000,
);

it(
  'blocks an inherited AsyncAPI analyzer downgrade under warning policies',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx, run }) => {
      await nx(governanceArgs);
      const name = 'shipping-events';
      const directory = 'contracts/asyncapi/' + name;
      await nx([
        'generate',
        pluginName + ':contract',
        '--name=' + name,
        '--format=json',
        '--no-interactive',
      ]);
      const projectPath = join(workspace, directory, 'project.json');
      const configPath = join(workspace, 'nx.json');
      const config = JSON.parse(await readFile(configPath, 'utf8'));
      const registration = config.plugins.find(
        (plugin: { plugin: string }) => plugin.plugin === pluginName,
      );
      registration.options = {
        breaking: {
          payloadAnalyzer: 'builtin',
          policy: { mode: 'warn', unclassified: 'warn' },
        },
      };
      await writeFile(configPath, JSON.stringify(config));
      await writeFile(
        join(workspace, directory, 'asyncapi.json'),
        JSON.stringify(shippingDocument()),
      );
      await run('git', ['init', '-q']);
      await run('git', ['add', 'nx.json', directory]);
      await run('git', [
        '-c',
        'user.name=Contract Fixture',
        '-c',
        'user.email=fixture@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        'Publish with builtin analysis',
      ]);
      const base = (await run('git', ['rev-parse', 'HEAD'])).stdout;
      const compare = (target: string, ...args: string[]) =>
        nx([
          'run',
          target,
          '--against=' + base,
          '--format=json',
          '--reportFile=reports/{protocol}/{projectName}.json',
          '--output-style=static',
          ...args,
        ]);
      const readReport = async (project: string) =>
        JSON.parse(
          await readFile(
            join(workspace, 'reports/asyncapi', project + '.json'),
            'utf8',
          ),
        );
      const expected = {
        baseline: { kind: 'git', identifier: base },
        decision: 'fail',
        success: false,
        policy: { mode: 'warn', unclassified: 'warn' },
        findings: [
          expect.objectContaining({
            ruleId: 'payload-analyzer-changed',
            project: name,
            classification: 'review-required',
            action: 'fail',
            before: 'builtin',
            after: 'none',
            message: expect.stringContaining(base),
          }),
        ],
      };
      await expect(
        compare(name + ':breaking', '--payloadAnalyzer=none'),
      ).rejects.toMatchObject({ exitCode: 1 });
      expect(await readReport(name)).toMatchObject(expected);

      const project = JSON.parse(await readFile(projectPath, 'utf8'));
      project.metadata.asyncapi.breaking = { payloadAnalyzer: 'none' };
      await writeFile(projectPath, JSON.stringify(project));
      await expect(
        compare('asyncapi-governance:check-deletions'),
      ).rejects.toMatchObject({ exitCode: 1 });
      expect(await readReport('asyncapi-governance')).toMatchObject(expected);

      await compare(name + ':breaking', '--payloadAnalyzer=builtin');
      expect(await readReport(name)).toMatchObject({
        decision: 'pass',
        findings: [],
      });

      registration.options.breaking.payloadAnalyzer = 'none';
      await writeFile(configPath, JSON.stringify(config));
      project.metadata.asyncapi.breaking.payloadAnalyzer = 'builtin';
      await writeFile(projectPath, JSON.stringify(project));
      await compare('asyncapi-governance:check-deletions');
      expect(await readReport('asyncapi-governance')).toMatchObject({
        decision: 'pass',
        findings: [],
      });

      project.metadata.asyncapi.breaking = { policy: { mode: 'warn' } };
      await writeFile(projectPath, JSON.stringify(project));
      await expect(
        compare('asyncapi-governance:check-deletions'),
      ).rejects.toMatchObject({ exitCode: 1 });
      expect(await readReport('asyncapi-governance')).toMatchObject(expected);
    }),
  120_000,
);

it(
  'pins an installed AsyncAPI policy independently of affected selection',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx, run }) => {
      await nx(governanceArgs);
      const name = 'shipping-events';
      const directory = 'contracts/asyncapi/' + name;
      const manifest = join(workspace, directory, 'package.json');
      const entry = join(workspace, directory, 'asyncapi.json');
      const configPath = join(workspace, 'nx.json');
      const config = JSON.parse(await readFile(configPath, 'utf8'));
      const registration = config.plugins.find(
        (plugin: { plugin: string }) => plugin.plugin === pluginName,
      );
      (registration.options ??= {}).breaking = {
        policy: { mode: 'warn', unclassified: 'error' },
      };
      await writeFile(configPath, JSON.stringify(config));

      const project = {
        name,
        nx: {
          metadata: {
            asyncapiBreaking: { policy: { mode: 'enforce' } },
            asyncapi: {
              entry: 'asyncapi.json',
              breaking: {
                payloadAnalyzer: 'none',
                policy: { source: 'current', mode: 'warn' },
              },
            },
          },
        },
      };
      const document = shippingDocument();
      await mkdir(join(workspace, directory), { recursive: true });
      await writeFile(manifest, JSON.stringify(project));
      await writeFile(entry, JSON.stringify(document));
      const git = (args: string[]) => run('git', args);
      await git(['init', '-q']);
      const commit = async (message: string) => {
        await git(['add', 'package.json', 'nx.json', directory]);
        await git([
          '-c',
          'user.name=Contract Fixture',
          '-c',
          'user.email=fixture@example.com',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '--allow-empty',
          '-qm',
          message,
        ]);
        return (await git(['rev-parse', 'HEAD'])).stdout;
      };
      const base = await commit('Publish in warning mode');
      const selectionBase = await commit('Set the affected comparison point');

      await writeFile(
        manifest,
        JSON.stringify({
          ...project,
          nx: {
            metadata: {
              asyncapi: {
                ...project.nx.metadata.asyncapi,
                breaking: {
                  payloadAnalyzer: 'none',
                  policy: {
                    source: 'current',
                    mode: 'enforce',
                    unclassified: 'warn',
                  },
                },
              },
            },
          },
        }),
      );
      document.channels.events.address = 'shipping-v2';
      await writeFile(entry, JSON.stringify(document));
      const release = await commit('Enforce from the next release');
      const source = '--policy.source=baseline';
      const args = [
        '--format=json',
        '--reportFile=reports/{protocol}/{projectName}.json',
        '--output-style=static',
      ];
      const affected = await nx([
        'affected',
        '-t',
        'breaking',
        '--base=' + selectionBase,
        '--head=' + release,
        '--against=' + base,
        source,
        ...args,
      ]);
      const savedReport = async () =>
        JSON.parse(
          await readFile(
            join(workspace, 'reports/asyncapi', name + '.json'),
            'utf8',
          ),
        );
      const report = await savedReport();
      const stdoutJson = affected.stdout.match(
        /^\{\n {2}"protocol": "asyncapi",[\s\S]*?^\}/m,
      );
      expect(stdoutJson).not.toBeNull();
      expect(JSON.parse(stdoutJson?.[0] ?? '')).toEqual(report);
      const historicalPolicy = {
        policy: { source: 'baseline', mode: 'warn', unclassified: 'error' },
        policyOrigin: {
          revision: base,
          project: name,
          fields: { mode: 'project', unclassified: 'workspace' },
        },
      };
      expect(report).toMatchObject({
        ...historicalPolicy,
        baseline: { identifier: base },
        status: 'breaking',
        decision: 'warn',
        success: true,
      });

      const compare = (against: string, ...overrides: string[]) =>
        nx([
          'run',
          name + ':breaking',
          '--against=' + against,
          ...args,
          ...overrides,
        ]);
      await expect(
        compare(base, '--policy.source=current'),
      ).rejects.toMatchObject({ exitCode: 1 });
      expect(await savedReport()).toMatchObject({
        policy: { source: 'current', mode: 'enforce', unclassified: 'warn' },
        status: 'breaking',
        decision: 'fail',
        success: false,
      });
      const text = await nx([
        'run',
        name + ':breaking',
        '--against=' + base,
        source,
        '--format=text',
        '--output-style=static',
      ]);
      expect(text.stdout).toContain(
        'Policy warn (unclassified: error). Policy source: baseline.',
      );
      expect(text.stdout).toContain(
        'Policy origin: ' +
          base +
          ' project ' +
          name +
          ' (mode: project, unclassified: workspace).',
      );

      await expect(
        nx([
          'run',
          name + ':breaking',
          '--against=' + base,
          source,
          '--reportFile=.git/report.json',
          '--output-style=static',
        ]),
      ).rejects.toThrow('Cannot write AsyncAPI reportFile');
      document.channels.events.messages.updated.payload.properties.id.type =
        'integer';
      await writeFile(entry, JSON.stringify(document));
      await expect(compare(base, source)).rejects.toMatchObject({
        exitCode: 1,
      });
      expect(await savedReport()).toMatchObject({
        ...historicalPolicy,
        status: 'breaking',
        decision: 'fail',
        findings: expect.arrayContaining([
          expect.objectContaining({
            classification: 'breaking',
            action: 'warn',
          }),
          expect.objectContaining({
            classification: 'unclassified',
            action: 'fail',
          }),
        ]),
      });

      project.nx.metadata.asyncapi.breaking.policy.mode = 'warn';
      await writeFile(manifest, JSON.stringify(project));
      document.channels.events.address = 'shipping-v3';
      await writeFile(entry, JSON.stringify(document));
      await expect(compare(release, source)).rejects.toMatchObject({
        exitCode: 1,
      });
      expect(await savedReport()).toMatchObject({
        policy: { source: 'baseline', mode: 'enforce', unclassified: 'warn' },
        policyOrigin: {
          revision: release,
          project: name,
          fields: { mode: 'project', unclassified: 'project' },
        },
        status: 'breaking',
        decision: 'fail',
        success: false,
      });
      await rm(join(workspace, directory), { recursive: true });
      await expect(
        nx([
          'run',
          'asyncapi-governance:check-deletions',
          '--against=' + base,
          source,
          '--output-style=static',
        ]),
      ).rejects.toThrow(
        /Policy warn \(unclassified: error\)[\s\S]*contract-removed/,
      );
    }),
  120_000,
);

it(
  'verifies history before skipping a new AsyncAPI project and preserves artifacts',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx, run }) => {
      await nx(governanceArgs);
      const configPath = join(workspace, 'nx.json');
      const config = JSON.parse(await readFile(configPath, 'utf8'));
      const registration = config.plugins.find(
        (plugin: { plugin: string }) => plugin.plugin === pluginName,
      );
      const git = (args: string[]) => run('git', args);
      await git(['init', '-q']);
      const commitPolicy = async (mode: string) => {
        (registration.options ??= {}).breaking = {
          policy: { mode, unclassified: 'warn' },
        };
        await writeFile(configPath, JSON.stringify(config));
        await git(['add', 'nx.json']);
        await git([
          '-c',
          'user.name=Contract Fixture',
          '-c',
          'user.email=fixture@example.com',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-qm',
          'Register AsyncAPI with mode ' + mode,
        ]);
        return (await git(['rev-parse', 'HEAD'])).stdout;
      };
      const invalid = await commitPolicy('invalid');
      const enrolled = await commitPolicy('warn');

      const name = 'new-shipping-events';
      await nx([
        'generate',
        pluginName + ':contract',
        '--name=' + name,
        '--format=json',
        '--no-interactive',
      ]);
      const document = JSON.stringify(shippingDocument());
      await writeFile(
        join(workspace, 'contracts/asyncapi', name, 'asyncapi.json'),
        document,
      );
      await writeFile(join(workspace, 'archived.json'), document);
      const compare = (...options: string[]) =>
        nx([
          'run',
          name + ':breaking',
          '--format=json',
          '--output-style=static',
          ...options,
        ]);
      const source = '--policy.source=baseline';
      const against = '--against=' + enrolled;
      const skipped = await compare(
        against,
        source,
        '--onMissingBaseline=skip-new',
        '--reportFile=reports/{projectName}.json',
      );
      expect(skipped.stdout).toContain('"status": "skipped-new"');
      expect(
        JSON.parse(
          await readFile(
            join(workspace, 'reports', 'asyncapi-' + name + '.json'),
            'utf8',
          ),
        ),
      ).toMatchObject({
        status: 'skipped-new',
        decision: 'pass',
        success: true,
        policy: { source: 'baseline', mode: 'enforce', unclassified: 'error' },
        policyOrigin: {
          revision: enrolled,
          fields: { mode: 'default', unclassified: 'default' },
          reason: 'new-project',
        },
      });
      await expect(compare(against, source)).rejects.toThrow(
        'No historical AsyncAPI contract',
      );
      await expect(
        compare('--against=' + invalid, source, '--onMissingBaseline=skip-new'),
      ).rejects.toThrow('Invalid historical AsyncAPI workspace policy');
      await expect(
        compare('--against=absent', source, '--onMissingBaseline=skip-new'),
      ).rejects.toThrow('Cannot resolve Git baseline');
      await expect(
        compare('--baselineFile=archived.json', source),
      ).rejects.toThrow('policy.source=baseline requires a Git baseline');
      await compare(
        '--baselineFile=archived.json',
        '--payloadAnalyzer=none',
        '--reportFile=reports/{projectName}.json',
      );
      const artifactReport = JSON.parse(
        await readFile(
          join(workspace, 'reports', 'asyncapi-' + name + '.json'),
          'utf8',
        ),
      );
      expect(artifactReport).toMatchObject({
        baseline: { kind: 'artifact', identifier: 'archived.json' },
        policy: { source: 'current' },
        status: 'pass',
        findings: [],
      });
      expect(artifactReport).not.toHaveProperty('policyOrigin');
      await expect(
        compare(against, source, '--policy.mode=warn'),
      ).rejects.toThrow(
        'Do not set policy.mode or policy.unclassified explicitly',
      );
      await expect(
        compare(against, source, '--policy.unclassified=warn'),
      ).rejects.toThrow(
        'Do not set policy.mode or policy.unclassified explicitly',
      );
    }),
  120_000,
);

it(
  'validates AsyncAPI target defaults and project ownership with a tarball install',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx, run }) => {
      await verifySinglePluginPreflight(workspace, nx, run);
      await nx(governanceArgs);
      await verifyRegistrationLifecycle(workspace, nx, run);
      await verifyTargetDefaultsBeforeAdoption(workspace, nx, pluginName);
      await verifyBundlePathPreflight(workspace, nx, pluginName);
      await verifyProspectiveScaffold(workspace, nx, pluginName);
      const { stdout } = await nx(['show', 'projects', '--json']);
      expect(JSON.parse(stdout)).toEqual(
        expect.arrayContaining(['fixture', 'asyncapi-governance']),
      );
    }),
  300_000,
);

it(
  'rejects AsyncAPI generators that would create projects hidden from Nx',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx, run }) => {
      const ignore = join(workspace, '.nxignore');
      const gitignore = join(workspace, '.gitignore');
      const config = join(workspace, 'nx.json');
      const initialConfig = await readFile(config, 'utf8');
      const contract = [
        'generate',
        pluginName + ':contract',
        '--name=visible-events',
        '--no-interactive',
      ];
      const contractRoot = 'contracts/asyncapi/visible-events';
      const governance = [...governanceArgs, '--skipInstall'];
      await writeFile(ignore, 'asyncapi-governance/**\n');
      await run('git', ['init', '-q']);
      await run('git', ['add', '.nxignore', 'nx.json']);
      const index = async () =>
        (await run('git', ['ls-files', '--stage'])).stdout;
      const show = async () =>
        (await nx(['show', 'projects', '--json'])).stdout;
      const rejectsWithoutWrites = async (args: string[]) => {
        const graph = await show();
        const before = await snapshot(workspace);
        const staged = await index();
        await expect(nx(args)).rejects.toThrow(/prospective Nx project graph/);
        expect(await snapshot(workspace)).toBe(before);
        expect(await index()).toBe(staged);
        expect(await show()).toBe(graph);
      };
      const checkTarget = async (name: string, target: string) => {
        const { stdout } = await nx(['show', 'project', name, '--json']);
        expect(JSON.parse(stdout).targets[target].executor).toBe(
          pluginName + ':' + target,
        );
      };

      await rejectsWithoutWrites(governance);
      await writeFile(ignore, contractRoot + '/**\n');
      await rejectsWithoutWrites([...contract, '--dry-run']);
      await rejectsWithoutWrites(contract);
      await writeFile(ignore, '');
      await writeFile(
        config,
        JSON.stringify({
          ...JSON.parse(initialConfig),
          plugins: [{ plugin: pluginName, exclude: [contractRoot + '/**'] }],
        }),
      );
      await rejectsWithoutWrites(contract);
      await writeFile(config, initialConfig);
      await nx(contract);
      await checkTarget('visible-events', 'bundle');

      const native = 'native/events';
      await mkdir(join(workspace, native), { recursive: true });
      await writeFile(
        join(workspace, native, 'asyncapi.yaml'),
        await readFile(join(workspace, contractRoot, 'asyncapi.yaml')),
      );
      await writeFile(gitignore, native + '/project.json\n');
      await rejectsWithoutWrites([
        'generate',
        pluginName + ':adopt',
        '--name=native-events',
        '--directory=' + native,
        '--entry=asyncapi.yaml',
        '--no-interactive',
      ]);

      const models = [
        'generate',
        pluginName + ':models',
        '--name=visible-models',
        '--contract=visible-events',
        '--language=go',
        '--package=events',
        '--no-interactive',
      ];
      const generated = 'libs/generated/asyncapi/visible-models';
      await writeFile(ignore, generated + '/asyncapi.codegen.json\n');
      await rejectsWithoutWrites(models);
      await writeFile(ignore, '');
      await nx(models);
      await checkTarget('visible-models', 'codegen');

      await nx(governance);
      await checkTarget('asyncapi-governance', 'check-deletions');
    }),
  300_000,
);

async function verifySinglePluginPreflight(
  workspace: string,
  nx: InstalledWorkspace['nx'],
  run: InstalledWorkspace['run'],
) {
  const config = join(workspace, 'nx.json');
  const initial = await readFile(config, 'utf8');
  const root = 'legacy/scripted';
  const packageFile = join(workspace, root, 'package.json');
  const contract = [
    'generate',
    pluginName + ':contract',
    '--name=scripted',
    '--directory=' + root,
    '--no-interactive',
  ];
  await run('git', ['init', '-q']);
  await run('git', ['add', 'nx.json']);
  const index = async () => (await run('git', ['ls-files', '--stage'])).stdout;
  const show = async () =>
    JSON.parse((await nx(['show', 'projects', '--json'])).stdout);
  const assertRejected = async (args: string[], error: RegExp) => {
    const graph = await show();
    const before = await snapshot(workspace);
    const beforeIndex = await index();
    await expect(nx(args)).rejects.toThrow(error);
    expect(await snapshot(workspace)).toBe(before);
    expect(await show()).toEqual(graph);
    expect(await index()).toBe(beforeIndex);
  };

  await mkdir(join(workspace, root), { recursive: true });
  try {
    const manifest = JSON.stringify({
      name: 'scripted',
      scripts: { lint: 'echo existing' },
    });
    await writeFile(packageFile, manifest);
    await assertRejected(contract, /lint.*collides with a package script/);
    await writeFile(
      config,
      JSON.stringify({
        ...JSON.parse(initial),
        plugins: [
          { plugin: pluginName, options: { lintTargetName: 'event-lint' } },
        ],
      }),
    );
    await nx(contract);
    expect(await readFile(packageFile, 'utf8')).toBe(manifest);
    const { stdout } = await nx(['show', 'project', 'scripted', '--json']);
    expect(JSON.parse(stdout).targets['event-lint'].executor).toBe(
      pluginName + ':lint',
    );
  } finally {
    await rm(join(workspace, 'legacy'), { recursive: true, force: true });
    await writeFile(config, initial);
  }

  try {
    for (const registered of [true, false]) {
      await writeFile(
        config,
        JSON.stringify({
          ...JSON.parse(initial),
          plugins: registered ? [pluginName] : [],
          targetDefaults: { 'check-deletions': { cache: true } },
        }),
      );
      await assertRejected(governanceArgs, /check-deletions.*uncached/);
    }
    await writeFile(
      config,
      JSON.stringify({
        ...JSON.parse(initial),
        plugins: [
          {
            plugin: pluginName,
            options: { checkDeletionsTargetName: 'audit' },
          },
        ],
        targetDefaults: { audit: { continuous: true } },
      }),
    );
    await assertRejected(governanceArgs, /audit.*run to completion/);
    await writeFile(
      config,
      JSON.stringify({
        ...JSON.parse(initial),
        plugins: [{ plugin: pluginName, include: ['contracts/**'] }],
      }),
    );
    await assertRejected(
      governanceArgs,
      /include asyncapi-governance\/project.json/,
    );
  } finally {
    await writeFile(config, initial);
  }
}

async function verifyRegistrationLifecycle(
  workspace: string,
  nx: InstalledWorkspace['nx'],
  run: InstalledWorkspace['run'],
) {
  const config = join(workspace, 'nx.json');
  const initial = JSON.parse(await readFile(config, 'utf8'));
  const configure = (next: object) =>
    writeFile(config, JSON.stringify({ ...initial, ...next }));
  const init = [
    'generate',
    pluginName + ':init',
    '--skipInstall',
    '--skipFormat',
    '--no-interactive',
  ];
  const show = async () => (await nx(['show', 'projects', '--json'])).stdout;
  const index = async () => (await run('git', ['ls-files', '--stage'])).stdout;
  const assertRejected = async (args: string[], error: RegExp) => {
    const graph = await show();
    const before = await snapshot(workspace);
    const staged = await index();
    await expect(nx(args)).rejects.toThrow(error);
    expect(await snapshot(workspace)).toBe(before);
    expect(await index()).toBe(staged);
    expect(await show()).toBe(graph);
  };
  const checkDeletions = async () =>
    JSON.parse(
      (await nx(['show', 'project', 'asyncapi-governance', '--json'])).stdout,
    ).targets['check-deletions'];

  const governanceFile = join(workspace, 'asyncapi-governance/project.json');
  const originalGovernance = await readFile(governanceFile, 'utf8');
  await nx([
    'generate',
    pluginName + ':contract',
    '--name=dormant-events',
    '--no-interactive',
  ]);
  try {
    await configure({
      plugins: [],
      targetDefaults: { [pluginName + ':bundle']: { inputs: [] } },
    });
    await assertRejected(
      [...init, '--dry-run'],
      /prospective Nx project graph/,
    );
    await assertRejected(init, /prospective Nx project graph/);
    await configure({
      plugins: [],
      targetDefaults: { 'check-deletions': { cache: true } },
    });
    await assertRejected(
      [...governanceArgs, '--skipInstall'],
      /uncached|prospective Nx project graph/,
    );
    await configure({
      plugins: [{ plugin: pluginName, include: ['contracts/**'] }],
    });
    await assertRejected(
      [...governanceArgs, '--skipInstall'],
      /include asyncapi-governance\/project.json/,
    );
    await writeFile(
      governanceFile,
      JSON.stringify({
        ...JSON.parse(originalGovernance),
        targets: { 'check-deletions': { cache: false } },
      }),
    );
    await configure({
      plugins: [],
      targetDefaults: { 'check-deletions': { cache: true } },
    });
    await nx([...governanceArgs, '--skipInstall']);
    const { stdout } = await nx([
      'show',
      'project',
      'dormant-events',
      '--json',
    ]);
    expect(JSON.parse(stdout).targets.bundle.executor).toBe(
      pluginName + ':bundle',
    );
    expect(await checkDeletions()).toMatchObject({
      executor: pluginName + ':check-deletions',
      cache: false,
    });
    const after = await snapshot(workspace);
    await nx([...governanceArgs, '--skipInstall']);
    expect(await snapshot(workspace)).toBe(after);
  } finally {
    await rm(join(workspace, 'contracts/asyncapi/dormant-events'), {
      recursive: true,
      force: true,
    });
    await writeFile(governanceFile, originalGovernance);
    await configure({});
  }
}

async function snapshot(workspace: string): Promise<string> {
  const digest = createHash('sha256');
  async function directory(relative: string): Promise<void> {
    const entries = await readdir(join(workspace, relative), {
      withFileTypes: true,
    });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!relative && entry.name === '.nx') continue;
      const path = join(relative, entry.name);
      const absolute = join(workspace, path);
      digest.update(JSON.stringify(path));
      if (entry.isDirectory()) await directory(path);
      else if (entry.isSymbolicLink()) digest.update(await readlink(absolute));
      else digest.update(await readFile(absolute));
    }
  }
  await directory('');
  return digest.digest('hex');
}

async function withRegistry(
  archive: Buffer,
  manifest: { name: string; version: string },
  run: (origin: string) => Promise<void>,
) {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url?.split('?')[0] ?? '');
    if (path === `/${manifest.name}`) {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          name: manifest.name,
          'dist-tags': { latest: manifest.version },
          versions: {
            [manifest.version]: {
              ...manifest,
              dist: { tarball: `${origin}/asyncapi.tgz` },
            },
          },
        }),
      );
    } else if (path === '/asyncapi.tgz') {
      response.setHeader('content-type', 'application/octet-stream');
      response.end(archive);
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Registry requires an IPv4 port.');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    await run(origin);
  } finally {
    const closed = new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    server.closeAllConnections();
    await closed;
  }
}

async function verifyTargetDefaultsBeforeAdoption(
  workspace: string,
  nx: NxRun,
  plugin: string,
) {
  const configPath = join(workspace, 'nx.json');
  const originalConfig = await readFile(configPath, 'utf8');
  const config = JSON.parse(originalConfig);
  config.plugins[0].options = { bundleTargetName: 'event-bundle' };
  const root = join(workspace, 'fixture');
  const project = join(root, 'project.json');
  const originalProject = await readFile(project, 'utf8');
  await writeFile(
    join(root, 'events.json'),
    JSON.stringify({
      asyncapi: '3.0.0',
      info: { title: 'Events', version: '1.0.0' },
      channels: {},
    }),
  );
  const adopt = () =>
    nx([
      'generate',
      plugin + ':adopt',
      '--project=fixture',
      '--entry=events.json',
      '--no-interactive',
    ]);
  const paths = ['{projectRoot}/events.json'];
  const executor = plugin + ':bundle';
  for (const [key, defaults, diagnostic] of [
    [
      executor,
      { inputs: paths },
      /targetDefaults.*event-bundle must retain the inferred AsyncAPI inputs/s,
    ],
    [
      'event-bundle',
      { inputs: paths },
      /targetDefaults.*event-bundle must retain the inferred AsyncAPI inputs/s,
    ],
    [
      executor,
      { dependsOn: [] },
      /fixture:event-bundle must depend on fixture:lint/,
    ],
    [
      'event-bundle',
      { outputs: [] },
      /event-bundle must retain the exact inferred AsyncAPI bundle file/,
    ],
  ] as const) {
    config.targetDefaults = { [key]: defaults };
    await writeFile(configPath, JSON.stringify(config));
    const before = await nx(['show', 'projects', '--json']);
    await expect(adopt()).rejects.toThrow(diagnostic);
    expect(await readFile(project, 'utf8')).toBe(originalProject);
    expect(
      JSON.parse((await nx(['show', 'projects', '--json'])).stdout),
    ).toEqual(JSON.parse(before.stdout));
  }
  if (nxVersion.startsWith('24.')) {
    const directory = join(workspace, 'unmanaged/events');
    await mkdir(directory, { recursive: true });
    await cp(join(root, 'events.json'), join(directory, 'events.json'));
    config.targetDefaults = {
      [executor]: [
        { filter: { projects: ['tag:role:production'] }, inputs: paths },
      ],
    };
    await writeFile(configPath, JSON.stringify(config));
    const before = await snapshot(workspace);
    await expect(
      nx([
        'generate',
        plugin + ':adopt',
        '--name=unmanaged-events',
        '--tags=role:production',
        '--directory=unmanaged/events',
        '--entry=events.json',
        '--no-interactive',
      ]),
    ).rejects.toThrow(
      /unmanaged-events:event-bundle must retain the inferred AsyncAPI inputs/,
    );
    expect(await snapshot(workspace)).toBe(before);
    expect(
      JSON.parse((await nx(['show', 'projects', '--json'])).stdout),
    ).not.toContain('unmanaged-events');
    await rm(join(workspace, 'unmanaged'), { recursive: true });
  }
  if (nxVersion.startsWith('24.')) {
    const hiddenRoot = '.contracts/native';
    const hiddenProject = join(workspace, hiddenRoot, 'project.json');
    await mkdir(join(workspace, hiddenRoot), { recursive: true });
    await cp(
      join(root, 'events.json'),
      join(workspace, hiddenRoot, 'events.json'),
    );
    await writeFile(
      hiddenProject,
      JSON.stringify({ name: 'native', tags: ['.internal'] }),
    );
    const adoptNative = () =>
      nx([
        'generate',
        plugin + ':adopt',
        '--project=native',
        '--entry=events.json',
        '--no-interactive',
      ]);
    const graph = JSON.parse((await nx(['show', 'projects', '--json'])).stdout);
    expect(graph).toContain('native');
    for (const selector of ['directory:**/native', 'tag:*internal']) {
      config.targetDefaults = {
        [executor]: [{ filter: { projects: [selector] }, inputs: [] }],
      };
      await writeFile(configPath, JSON.stringify(config));
      const before = await snapshot(workspace);
      await expect(adoptNative()).rejects.toThrow(
        /targetDefaults.*native:event-bundle must retain the inferred AsyncAPI inputs/s,
      );
      expect(await snapshot(workspace)).toBe(before);
      expect(
        JSON.parse((await nx(['show', 'projects', '--json'])).stdout),
      ).toEqual(graph);
    }
    config.targetDefaults = {
      [executor]: [
        {
          filter: { projects: ['directory:**/native', 'tag:*internal'] },
          inputs: ['...', ...paths],
        },
      ],
    };
    await writeFile(configPath, JSON.stringify(config));
    await adoptNative();
    await nx(['run', 'native:event-bundle', '--output-style=static']);
    await expect(
      access(join(workspace, 'dist/contracts/asyncapi/native/asyncapi.yaml')),
    ).resolves.toBeUndefined();
    await rm(join(workspace, '.contracts'), { recursive: true });
  }
  config.targetDefaults = {
    'event-bundle': { inputs: paths },
    [executor]: {
      inputs: ['...', ...paths],
      dependsOn: ['lint'],
      outputs: [
        '{workspaceRoot}/dist/contracts/asyncapi/fixture/asyncapi.yaml',
      ],
    },
  };
  await writeFile(configPath, JSON.stringify(config));
  await adopt();
  await nx(['run', 'fixture:event-bundle', '--output-style=static']);
  expect(
    JSON.parse(await readFile(project, 'utf8')).metadata.asyncapi.entry,
  ).toBe('events.json');
  await writeFile(project, originalProject);
  await writeFile(configPath, originalConfig);
  await rm(join(root, 'events.json'));
}

async function verifyContracts(
  workspace: string,
  nx: (args: string[]) => PromiseLike<{ stdout: string }>,
  local: NodeJS.Require,
): Promise<void> {
  const generate = (generator: string, ...args: string[]) =>
    nx([
      'generate',
      `@hao-nx-toolkit/asyncapi:${generator}`,
      ...args,
      '--no-interactive',
    ]);
  const { Parser } = local('@asyncapi/parser');
  for (const format of ['yaml', 'json']) {
    for (const layout of ['single', 'modular']) {
      const name = `${layout}-${format}`;
      const args = [
        `--name=${name}`,
        `--format=${format}`,
        `--layout=${layout}`,
      ];
      const root = join(workspace, 'contracts', 'asyncapi', name);
      const entry = `asyncapi.${format}`;
      await generate('contract', ...args);
      const project = JSON.parse(
        await readFile(join(root, 'project.json'), 'utf8'),
      );
      expect(project.metadata.asyncapi).toEqual({
        entry,
        ruleset: '.spectral.yaml',
      });
      const source = join(root, entry);
      const parsed = await new Parser().parse(await readFile(source, 'utf8'), {
        source,
      });
      expect(parsed.document, JSON.stringify(parsed.diagnostics)).toBeDefined();
      if (layout === 'modular')
        await access(join(root, 'schemas', `status.${format}`));
      const before = await readFile(join(root, 'project.json'), 'utf8');
      await generate('contract', ...args);
      expect(await readFile(join(root, 'project.json'), 'utf8')).toBe(before);
    }
  }

  const inherited = join(workspace, 'fixture');
  const originalProject = {
    name: 'fixture',
    tags: ['scope:shared', 'role:production'],
    targets: { verify: { command: 'echo keep' } },
    metadata: { owner: 'shipping' },
  };
  await writeFile(
    join(inherited, 'project.json'),
    JSON.stringify(originalProject),
  );
  const modularRoot = join(workspace, 'contracts/asyncapi/modular-json');
  const modular = JSON.parse(
    await readFile(join(modularRoot, 'asyncapi.json'), 'utf8'),
  );
  modular.channels.statusChanged.messages.StatusChanged.payload.$ref =
    '../contracts/asyncapi/modular-json/schemas/status.json';
  const modularSource = JSON.stringify(modular);
  await writeFile(join(inherited, 'spec.json'), modularSource);
  const fixtureFile = join(inherited, 'project.json');
  const replaceInputs = JSON.stringify({
    ...originalProject,
    targets: {
      ...originalProject.targets,
      bundle: { inputs: ['{projectRoot}/project.json'] },
    },
  });
  await writeFile(fixtureFile, replaceInputs);
  await expect(
    generate('adopt', '--project=fixture', '--entry=spec.json'),
  ).rejects.toThrow(/bundle must retain the inferred AsyncAPI inputs/);
  expect(await readFile(fixtureFile, 'utf8')).toBe(replaceInputs);
  await writeFile(fixtureFile, JSON.stringify(originalProject));
  await generate('adopt', '--project=fixture', '--entry=spec.json');
  expect(
    JSON.parse(await readFile(join(inherited, 'project.json'), 'utf8')),
  ).toEqual({
    ...originalProject,
    metadata: { ...originalProject.metadata, asyncapi: { entry: 'spec.json' } },
  });
  expect(await readFile(join(inherited, 'spec.json'), 'utf8')).toBe(
    modularSource,
  );

  const valid = await readFile(
    join(workspace, 'contracts/asyncapi/single-yaml/asyncapi.yaml'),
    'utf8',
  );
  const packageFile = join(workspace, 'package.json');
  await writeFile(
    packageFile,
    JSON.stringify({
      ...JSON.parse(await readFile(packageFile, 'utf8')),
      workspaces: ['services/*'],
    }),
  );
  const legacy = join(workspace, 'services', 'legacy');
  await mkdir(legacy, { recursive: true });
  const manifest = {
    name: 'legacy-events',
    private: true,
    keywords: ['shipping'],
    scripts: { test: 'echo retained', lint: 'echo package-lint-retained' },
    nx: {
      tags: ['scope:shared', 'role:production'],
      metadata: {
        owner: 'shipping',
        asyncapiBreaking: { onMissingBaseline: 'skip-new' },
      },
      targets: { verify: { command: 'echo retained' }, lint: { cache: true } },
    },
  };
  await writeFile(join(legacy, 'package.json'), JSON.stringify(manifest));
  const entry = join(legacy, 'events.yaml');
  await writeFile(entry, valid);
  await writeFile(
    join(legacy, '.gitignore'),
    '# Keep legacy rules\nlocal.yml\n',
  );
  const projectConf = join(inherited, 'project.json');
  const fixtureBytes = JSON.stringify(originalProject);
  const packageConf = join(legacy, 'package.json');
  const nxConfigPath = join(workspace, 'nx.json');
  const nxConfigBytes = await readFile(nxConfigPath, 'utf8');
  const oldFixture = await readFile(projectConf, 'utf8');
  await writeFile(projectConf, fixtureBytes);
  const collisions = JSON.parse(nxConfigBytes);
  collisions.plugins[0].options = { lintTargetName: 'verify' };
  await writeFile(nxConfigPath, JSON.stringify(collisions));
  const adoptionArgs = [
    ['--project=fixture', '--entry=spec.json'],
    ['--project=legacy-events', '--entry=events.yaml'],
  ];
  for (const args of adoptionArgs) {
    await expect(generate('adopt', ...args)).rejects.toThrow(
      /target "verify" already has a different executor/,
    );
  }
  expect(await readFile(projectConf, 'utf8')).toBe(fixtureBytes);
  expect(JSON.parse(await readFile(packageConf, 'utf8'))).toEqual(manifest);
  await writeFile(nxConfigPath, nxConfigBytes);
  await generate('adopt', ...adoptionArgs[0]);
  expect(JSON.parse(await readFile(projectConf, 'utf8'))).toEqual(
    JSON.parse(oldFixture),
  );

  const adopt = ['--project=legacy-events', '--entry=events.yaml'];
  await expect(generate('adopt', ...adopt)).rejects.toThrow(
    /target "lint" collides with a package script/,
  );
  expect(await readFile(packageConf, 'utf8')).toBe(JSON.stringify(manifest));
  const renamedLint = JSON.parse(nxConfigBytes);
  renamedLint.plugins[0].options = { lintTargetName: 'event-lint' };
  await writeFile(nxConfigPath, JSON.stringify(renamedLint));
  if (nxVersion.startsWith('24.')) {
    const target = '@hao-nx-toolkit/asyncapi:bundle';
    const projects = JSON.parse(
      (await nx(['show', 'projects', '--json'])).stdout,
    );
    for (const selector of [
      'tag:npm:private',
      'tag:npm:shipping',
      'name:leg.cy-events',
    ]) {
      await writeFile(
        nxConfigPath,
        JSON.stringify({
          ...renamedLint,
          targetDefaults: {
            ...renamedLint.targetDefaults,
            [target]: [{ filter: { projects: [selector] }, inputs: [] }],
          },
        }),
      );
      const before = await snapshot(workspace);
      await expect(generate('adopt', ...adopt)).rejects.toThrow(
        /legacy-events:bundle must retain the inferred AsyncAPI inputs/,
      );
      expect(await snapshot(workspace)).toBe(before);
      expect(
        JSON.parse((await nx(['show', 'projects', '--json'])).stdout),
      ).toEqual(projects);
    }
    renamedLint.targetDefaults = {
      ...renamedLint.targetDefaults,
      [target]: [
        {
          filter: { projects: ['tag:npm:private', 'name:leg.cy-events'] },
          inputs: ['...', '{projectRoot}/package.json'],
        },
      ],
    };
    await writeFile(nxConfigPath, JSON.stringify(renamedLint));
  }

  await generate('adopt', ...adopt, '--dry-run');
  expect(
    JSON.parse(await readFile(join(legacy, 'package.json'), 'utf8')),
  ).toEqual(manifest);
  await generate('adopt', ...adopt);
  const configured = await readFile(join(legacy, 'package.json'), 'utf8');
  expect(JSON.parse(configured)).toEqual({
    ...manifest,
    nx: {
      ...manifest.nx,
      metadata: { ...manifest.nx.metadata, asyncapi: { entry: 'events.yaml' } },
    },
  });
  await expect(access(join(legacy, 'project.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
  expect(await readFile(entry, 'utf8')).toBe(valid);
  expect(await readFile(join(legacy, '.gitignore'), 'utf8')).toBe(
    '# Keep legacy rules\nlocal.yml\n',
  );
  await generate('adopt', ...adopt);
  expect(await readFile(join(legacy, 'package.json'), 'utf8')).toBe(configured);
  expect(
    (await nx(['run', 'legacy-events:lint', '--output-style=static'])).stdout,
  ).toContain('package-lint-retained');

  const graph = JSON.parse((await nx(['graph', '--print'])).stdout).graph;
  const legacyProject = graph.nodes['legacy-events'].data;
  expect(legacyProject.metadata).toMatchObject({
    asyncapi: { entry: 'events.yaml' },
  });
  if (nxVersion.startsWith('24.')) {
    expect(legacyProject.targets.bundle.inputs).toEqual(
      expect.arrayContaining([
        '{workspaceRoot}/services/legacy/events.yaml',
        '{projectRoot}/package.json',
      ]),
    );
  }
  const bundle = 'dist/contracts/asyncapi/legacy-events/asyncapi.yaml';
  expect(
    local('@hao-nx-toolkit/asyncapi/devkit').resolveAsyncApiContract(
      graph,
      'legacy-events',
    ),
  ).toEqual({
    protocol: 'asyncapi',
    name: 'legacy-events',
    root: 'services/legacy',
    entry: 'services/legacy/events.yaml',
    bundle: { target: 'bundle', output: bundle },
  });
  await nx(['run', 'legacy-events:bundle', '--output-style=static']);
  expect(await readFile(join(workspace, bundle), 'utf8')).toContain(
    'StatusChanged',
  );
  await generate(
    'models',
    '--name=legacy-events-go',
    '--contract=legacy-events',
    '--language=go',
    '--package=legacy',
  );
  await nx(['run', 'legacy-events-go:codegen', '--output-style=static']);
  const modelRoot = join(workspace, 'libs/generated/asyncapi/legacy-events-go');
  expect(
    await readFile(join(modelRoot, 'generated/StatusChanged.go'), 'utf8'),
  ).toContain('type StatusChanged struct');
  await rm(modelRoot, { recursive: true });

  await writeFile(entry, valid.replace('action: send', 'action: publish'));
  await expect(generate('adopt', ...adopt)).rejects.toMatchObject({
    stderr: expect.stringContaining('Invalid AsyncAPI contract'),
  });
  await expect(
    generate('contract', '--name=legacy-events'),
  ).rejects.toMatchObject({
    stderr: expect.stringContaining('already exists'),
  });
  await expect(
    generate('contract', '--name=collision', '--directory=services/legacy'),
  ).rejects.toMatchObject({
    stderr: expect.stringContaining('path is in use'),
  });
  expect(await readFile(join(legacy, 'package.json'), 'utf8')).toBe(configured);
  await writeFile(entry, valid);
  // The later fixture tests expect the default target names.
  const restored = JSON.parse(configured);
  delete restored.scripts.lint;
  delete restored.nx.targets.lint;
  await writeFile(packageConf, JSON.stringify(restored));
  await writeFile(nxConfigPath, nxConfigBytes);
}

async function verifyExecutors(
  workspace: string,
  nx: (args: string[]) => PromiseLike<unknown>,
): Promise<void> {
  const root = join(workspace, 'contracts/asyncapi/single-yaml');
  const source = join(root, 'asyncapi.yaml');
  const valid = await readFile(source, 'utf8');
  await nx(['run', 'single-yaml:validate', '--output-style=static']);
  const invalid = valid.replace('action: send', 'action: publish');
  expect(invalid).not.toBe(valid);
  await writeFile(source, invalid);
  await expect(
    nx(['run', 'single-yaml:validate', '--output-style=static']),
  ).rejects.toThrow('operations.publishStatus.action');
  expect(await readFile(source, 'utf8')).toBe(invalid);
  await writeFile(source, valid);

  await writeFile(
    join(root, '.spectral.yaml'),
    [
      'rules:',
      '  team-title:',
      '    severity: error',
      '    given: $.info.title',
      '    then:',
      '      function: pattern',
      '      functionOptions:',
      '        match: "^Team "',
    ].join('\n') + '\n',
  );
  await nx(['run', 'single-yaml:validate', '--output-style=static']);
  await expect(
    nx(['run', 'single-yaml:lint', '--output-style=static']),
  ).rejects.toThrow('team-title');
  const complying = valid.replace('title: single-yaml', 'title: Team Status');
  expect(complying).not.toBe(valid);
  await writeFile(source, complying);
  await nx(['run', 'single-yaml:lint', '--output-style=static']);
  expect(await readFile(source, 'utf8')).toBe(complying);
}

async function verifyBundles(
  workspace: string,
  nx: (args: string[]) => PromiseLike<{ stdout: string }>,
  local: NodeJS.Require,
): Promise<void> {
  const nxJson = join(workspace, 'nx.json');
  const settings = await readFile(nxJson, 'utf8');
  await writeFile(
    nxJson,
    JSON.stringify({
      ...JSON.parse(settings),
      plugins: [
        {
          plugin: '@hao-nx-toolkit/asyncapi',
          options: {
            validateTargetName: 'event-validate',
            lintTargetName: 'event-lint',
            bundleTargetName: 'event-bundle',
          },
        },
      ],
    }),
  );
  const shared = join(workspace, 'shared');
  await mkdir(shared);
  await writeFile(
    join(shared, 'project.json'),
    JSON.stringify({ name: 'shared-schemas' }),
  );
  await writeFile(
    join(shared, 'shared-status.json'),
    JSON.stringify({
      type: 'object',
      properties: { status: { type: 'string' } },
    }),
  );
  const { Parser } = local('@asyncapi/parser');
  for (const format of ['yaml', 'json']) {
    const name = 'modular-' + format;
    const root = join(workspace, 'contracts/asyncapi', name);
    const config = join(root, 'project.json');
    const project = JSON.parse(await readFile(config, 'utf8'));
    delete project.metadata.asyncapi.ruleset;
    await writeFile(config, JSON.stringify(project));
    const file = join(root, 'asyncapi.' + format);
    const original = await readFile(file, 'utf8');
    const contract = original.replace(
      './schemas/status.' + format,
      '../../../shared/shared-status.json',
    );
    expect(contract).not.toBe(original);
    await writeFile(file, contract);
    const runBundle = () =>
      nx(['run', name + ':event-bundle', '--output-style=static']);
    await runBundle();

    const output = join(
      workspace,
      'dist/contracts/asyncapi',
      name,
      'asyncapi.yaml',
    );
    const bundled = await readFile(output, 'utf8');
    expect(bundled).not.toContain('shared-status.json');
    const parsed = await new Parser().parse(bundled);
    expect(parsed.document, JSON.stringify(parsed.diagnostics)).toBeDefined();
    const [message] = parsed.document.allMessages().all();
    expect(message.payload().properties().status.type()).toBe('string');
    expect(await readFile(file, 'utf8')).toBe(contract);

    const remote = contract.replace(
      '../../../shared/shared-status.json',
      'https://example.invalid/shared-status.json',
    );
    await writeFile(file, remote);
    await expect(runBundle()).rejects.toThrow('Unsupported reference');
    expect(await readFile(output, 'utf8')).toBe(bundled);
    await writeFile(file, contract);
  }
  const { stdout: affected } = await nx([
    'show',
    'projects',
    '--affected',
    '--json',
    '--files=shared/shared-status.json',
  ]);
  const selected = JSON.parse(affected);
  expect(selected).toEqual(
    expect.arrayContaining(['modular-yaml', 'modular-json', 'shared-schemas']),
  );
  expect(selected).not.toContain('single-yaml');
  expect(selected).not.toContain('legacy-events');

  const { stdout: graph } = await nx(['graph', '--print']);
  const devkit = local('@hao-nx-toolkit/asyncapi/devkit');
  const descriptor = devkit.resolveAsyncApiContract(
    JSON.parse(graph).graph,
    'modular-yaml',
  );
  expect(descriptor).toEqual({
    name: 'modular-yaml',
    protocol: 'asyncapi',
    root: 'contracts/asyncapi/modular-yaml',
    entry: 'contracts/asyncapi/modular-yaml/asyncapi.yaml',
    bundle: {
      target: 'event-bundle',
      output: 'dist/contracts/asyncapi/modular-yaml/asyncapi.yaml',
    },
  });

  await writeFile(
    join(workspace, 'contract-consumer.cts'),
    [
      "import { resolveAsyncApiContract, createBundleDependency, createBundleInput } from '@hao-nx-toolkit/asyncapi/devkit';",
      "import type { AsyncApiContractDescriptor } from '@hao-nx-toolkit/asyncapi/devkit';",
      'export function link(graph: Parameters<typeof resolveAsyncApiContract>[0]) {',
      "  const contract: AsyncApiContractDescriptor = resolveAsyncApiContract(graph, 'modular-yaml');",
      '  return { dependsOn: [createBundleDependency(contract)], inputs: [createBundleInput(contract)] };',
      '}',
    ].join('\n'),
  );

  const output = join(workspace, descriptor.bundle.output);
  const bundle = () =>
    nx(['run', 'modular-yaml:event-bundle', '--output-style=static']);
  // Warm after both projects' shared-reference edges are in place.
  await bundle();
  expect((await bundle()).stdout).toMatch(
    /modular-yaml:event-bundle +\[(?:local cache|existing outputs match the cache)/,
  );
  const originalBundle = await readFile(output, 'utf8');
  await rm(output);
  const restored = await bundle();
  expect(restored.stdout).toMatch(/modular-yaml:event-bundle +\[local cache\]/);
  expect(await readFile(output, 'utf8')).toBe(originalBundle);
  await writeFile(
    join(shared, 'shared-status.json'),
    JSON.stringify({
      type: 'object',
      properties: { status: { type: 'integer' } },
    }),
  );
  for (const name of ['modular-yaml', 'modular-json']) {
    await nx(['run', name + ':event-bundle', '--output-style=static']);
    const bundled = await readFile(
      join(workspace, 'dist/contracts/asyncapi', name, 'asyncapi.yaml'),
      'utf8',
    );
    const parsed = await new Parser().parse(bundled);
    expect(
      parsed.document
        .allMessages()
        .all()[0]
        .payload()
        .properties()
        .status.type(),
    ).toBe('integer');
  }
  const ignore = join(workspace, '.nxignore');
  await writeFile(ignore, 'shared/shared-status.json\n');
  await bundle();
  expect((await bundle()).stdout).toMatch(
    /modular-yaml:event-bundle +\[(?:local cache|existing outputs match the cache)/,
  );
  const payload = join(shared, 'shared-status.json');
  const beforeIgnoring = await readFile(payload, 'utf8');
  await writeFile(
    payload,
    JSON.stringify({
      type: 'object',
      properties: { status: { type: 'boolean' } },
    }),
  );
  await bundle();
  const updated = await new Parser().parse(await readFile(output, 'utf8'));
  expect(
    updated.document
      .allMessages()
      .all()[0]
      .payload()
      .properties()
      .status.type(),
  ).toBe('boolean');
  await writeFile(payload, beforeIgnoring);
  await rm(ignore);
  const projectFile = join(
    workspace,
    'contracts/asyncapi/modular-yaml/project.json',
  );
  const projectBytes = await readFile(projectFile, 'utf8');
  const project = JSON.parse(projectBytes);
  project.metadata.asyncapi.ruleset = '.spectral.yaml';
  await writeFile(projectFile, JSON.stringify(project));
  const rules = join(shared, 'shared-rules.yaml');
  await writeFile(
    join(dirname(projectFile), '.spectral.yaml'),
    'extends: "../../../shared/shared-rules.yaml"\n',
  );
  const rule = (type: string) =>
    JSON.stringify({
      rules: {
        'title-type': {
          given: '$.info.title',
          severity: 'error',
          then: { function: 'schema', functionOptions: { schema: { type } } },
        },
      },
    });
  await writeFile(rules, rule('string'));
  const lint = () =>
    nx(['run', 'modular-yaml:event-lint', '--output-style=static']);
  await lint();
  expect((await lint()).stdout).toMatch(
    /modular-yaml:event-lint +\[(?:local cache|existing outputs match the cache)/,
  );
  await writeFile(rules, rule('number'));
  await expect(lint()).rejects.toThrow('title-type');
  await writeFile(projectFile, projectBytes);
  await bundle();
  await writeFile(nxJson, settings);
}

async function verifyDoctor(
  workspace: string,
  nx: (args: string[]) => PromiseLike<{ stdout: string; stderr: string }>,
): Promise<void> {
  const contract = join(
    workspace,
    'contracts/asyncapi/modular-json/asyncapi.json',
  );
  const manual = join(
    workspace,
    'libs/generated/asyncapi/order-go/generated/manual.txt',
  );
  const original = await readFile(contract, 'utf8');
  await writeFile(
    contract,
    original.replace('shared-status.json', 'missing-status.json'),
  );
  await mkdir(dirname(manual), { recursive: true });
  await writeFile(manual, 'Keep my hand-written file\n');
  const specs = await snapshot(workspace);
  const { stdout, stderr } = await nx([
    'generate',
    '@hao-nx-toolkit/asyncapi:doctor',
    '--no-interactive',
  ]);
  expect(stdout + stderr).toContain(
    'Missing AsyncAPI document "shared/missing-status.json"',
  );
  expect(stdout + stderr).toContain('Unmanaged entry');
  expect(stdout + stderr).toContain('manual.txt');
  expect(await snapshot(workspace)).toBe(specs);
  await writeFile(contract, original);
  await rm(manual);
}

async function verifyMissingTools(
  workspace: string,
  nx: (args: string[]) => PromiseLike<unknown>,
): Promise<void> {
  const bundle = join(
    workspace,
    'dist/contracts/asyncapi/modular-json/asyncapi.yaml',
  );
  const original = await readFile(bundle, 'utf8');
  for (const [tool, target, ...args] of [
    ['@asyncapi/parser', 'validate'],
    ['@stoplight/spectral-cli', 'lint'],
    ['@asyncapi/bundler', 'bundle'],
    [
      '@asyncapi/diff',
      'breaking',
      '--baselineFile=release-baseline.yaml',
      '--policy.mode=warn',
    ],
  ]) {
    const directory = join(workspace, 'node_modules', tool);
    const disabled = directory + '.disabled';
    await rename(directory, disabled);
    try {
      await expect(
        nx(['run', 'modular-json:' + target, '--output-style=static', ...args]),
      ).rejects.toThrow('Missing ' + tool + '@');
      if (tool === '@asyncapi/parser') {
        await expect(
          nx([
            'run',
            'modular-json:breaking',
            '--baselineFile=release-baseline.yaml',
            '--output-style=static',
          ]),
        ).rejects.toThrow('Missing ' + tool + '@');
      }
      expect(await readFile(bundle, 'utf8')).toBe(original);
    } finally {
      await rename(disabled, directory);
    }
  }
}

type NxRun = (args: string[]) => PromiseLike<{ stdout: string }>;
type FixtureRun = (
  program: string,
  args: string[],
  cwd?: string,
) => PromiseLike<{ stdout: string }>;

async function verifyProspectiveScaffold(
  workspace: string,
  nx: NxRun,
  plugin: string,
) {
  const nxFile = join(workspace, 'nx.json');
  const original = await readFile(nxFile, 'utf8');
  const config = JSON.parse(original);
  const peer = './scaffold-peer.cjs';
  const root = 'scaffold-candidate';
  const show = async () =>
    JSON.parse((await nx(['show', 'projects', '--json'])).stdout);
  const generate = () =>
    nx([
      'generate',
      plugin + ':contract',
      '--name=' + root,
      '--directory=' + root,
      '--no-interactive',
    ]);
  const modelRoot = 'scaffold-candidate-models';
  const governanceRoot = 'asyncapi-governance';
  const governanceFile = join(workspace, governanceRoot, 'project.json');
  const governance = await readFile(governanceFile);
  await writeFile(
    join(workspace, peer),
    `const targets = {
      '${root}': { bundle: { inputs: [] } },
      '${modelRoot}': { codegen: { inputs: [] } },
      '${governanceRoot}': {
        'check-deletions': { executor: 'nx:run-commands', options: { command: 'echo peer' } }
      }
    };
    exports.createNodesV2 = ['**/project.json', (files) =>
      files.flatMap((file) => {
        const root = file.slice(0, -'/project.json'.length);
        return targets[root] ? [[file, { projects: { [root]: { root, targets: targets[root] } } }]] : [];
      })
    ];`,
  );
  const models = () =>
    nx([
      'generate',
      plugin + ':models',
      '--contract=' + root,
      '--name=' + modelRoot,
      '--directory=' + modelRoot,
      '--language=go',
      '--package=events',
      '--no-interactive',
    ]);
  const expectUnchanged = async (operation: () => PromiseLike<unknown>) => {
    const before = await snapshot(workspace);
    const graph = await show();
    await expect(operation()).rejects.toThrow(
      /prospective Nx project graph is invalid/,
    );
    expect(await snapshot(workspace)).toBe(before);
    expect(await show()).toEqual(graph);
  };
  try {
    await writeFile(
      nxFile,
      JSON.stringify({ ...config, plugins: [plugin, peer] }),
    );
    await expectUnchanged(generate);

    await writeFile(
      nxFile,
      JSON.stringify({ ...config, plugins: [peer, plugin] }),
    );
    await generate();
    expect(await show()).toContain(root);
    // Remove the candidate override for the already-validated contract before
    // checking generation with the peer registered last.
    const registration = await readFile(join(workspace, peer), 'utf8');
    await writeFile(
      join(workspace, peer),
      registration.replace(`'${root}': { bundle: { inputs: [] } },`, ''),
    );
    await rm(governanceFile);
    await rmdir(dirname(governanceFile));
    await writeFile(
      nxFile,
      JSON.stringify({ ...config, plugins: [plugin, peer] }),
    );
    await expectUnchanged(models);
    await expectUnchanged(() => nx([...governanceArgs, '--skipInstall']));
  } finally {
    await writeFile(nxFile, original);
    await rm(join(workspace, peer), { force: true });
    await rm(join(workspace, root), { recursive: true, force: true });
    await rm(join(workspace, modelRoot), { recursive: true, force: true });
    await mkdir(dirname(governanceFile), { recursive: true });
    await writeFile(governanceFile, governance);
  }
}

async function verifyBundlePathPreflight(
  workspace: string,
  nx: NxRun,
  plugin: string,
) {
  const nxJson = join(workspace, 'nx.json');
  const original = await readFile(nxJson, 'utf8');
  const config = JSON.parse(original);
  const name = 'colliding-events';
  const relativeRoot = 'contracts/asyncapi/' + name;
  const root = join(workspace, relativeRoot);
  const inferred = join(workspace, 'inferred-fixture');
  const adoptedRoot = 'foreign-codegen/ports/adopted';
  const modelContract = 'path-guard-contract';
  const modelRoot = 'path-guard-models';
  await mkdir(inferred);
  await writeFile(join(inferred, 'case.marker'), '');
  await writeFile(
    join(inferred, 'register.cjs'),
    `exports.createNodesV2 = ['**/case.marker', (files) => files.map((file) =>
      [file, { projects: { 'inferred-fixture': {
        name: 'inferred-fixture', root: 'inferred-fixture',
        tags: ['fixture-owned'],
        targets: { image: {
          executor: '@hao-nx-toolkit/protobuf:bundle',
          outputs: ['{workspaceRoot}/foreign-image/colliding-events/asyncapi.yaml']
        }, escapedImage: {
          executor: '@hao-nx-toolkit/protobuf:bundle',
          outputs: ['{workspaceRoot}/./{!}images/inventory/schema.binpb']
        }, codegen: {
          executor: '@hao-nx-toolkit/protobuf:codegen',
          outputs: ['{workspaceRoot}/foreign-codegen/ports']
        } }
      }, 'virtual-owner': { name: 'virtual-owner', root: 'virtual-owner' } } }]
    )];`,
  );
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, 'asyncapi.yaml'),
    'asyncapi: 3.0.0\ninfo: { title: Legacy, version: 1.0.0 }\nchannels: {}\n',
  );
  try {
    for (const [bundleDirectory, kind, args] of [
      [
        'contracts/asyncapi',
        'contract',
        ['--format=json', '--directory=' + relativeRoot],
      ],
      [
        'contracts/asyncapi',
        'adopt',
        ['--entry=asyncapi.yaml', '--directory=' + relativeRoot],
      ],
      ['fixture', 'contract', ['--directory=separate-collision']],
      [
        'inferred-fixture/bundles',
        'contract',
        ['--directory=separate-collision'],
      ],
      ['foreign-image', 'contract', ['--directory=separate-collision']],
    ] as const) {
      await writeFile(
        nxJson,
        JSON.stringify({
          ...config,
          plugins: [
            './inferred-fixture/register.cjs',
            { plugin, options: { bundleDirectory } },
          ],
        }),
      );
      const before = await snapshot(workspace);
      const show = () => nx(['show', 'projects', '--json']);
      const { stdout: baseline } = await show();
      expect(JSON.parse(baseline)).toContain('inferred-fixture');
      await expect(
        nx([
          'generate',
          plugin + ':' + kind,
          '--name=' + name,
          ...args,
          '--no-interactive',
        ]),
      ).rejects.toThrow(/colliding-events:bundle bundle output .* overlaps/);
      expect(await snapshot(workspace)).toBe(before);
      expect(JSON.parse((await show()).stdout)).toEqual(JSON.parse(baseline));
    }
    await writeFile(
      nxJson,
      JSON.stringify({
        ...config,
        plugins: ['./inferred-fixture/register.cjs', { plugin }],
      }),
    );
    await nx([
      'generate',
      plugin + ':contract',
      '--name=' + modelContract,
      '--no-interactive',
    ]);
    await nx([
      'generate',
      plugin + ':models',
      '--name=path-guard-models',
      '--contract=' + modelContract,
      '--language=go',
      '--package=events',
      '--directory=' + modelRoot,
      '--no-interactive',
    ]);
    await mkdir(join(workspace, adoptedRoot), { recursive: true });
    await copyFile(
      join(root, 'asyncapi.yaml'),
      join(workspace, adoptedRoot, 'asyncapi.yaml'),
    );
    const escapedAdoptionRoot = '!images/inventory';
    await mkdir(join(workspace, escapedAdoptionRoot), { recursive: true });
    await copyFile(
      join(root, 'asyncapi.yaml'),
      join(workspace, escapedAdoptionRoot, 'asyncapi.yaml'),
    );
    const show = () => nx(['show', 'projects', '--json']);
    const { stdout: baseline } = await show();
    expect(JSON.parse(baseline)).toContain('path-guard-models');
    for (const [kind, projectName, directory, extra, diagnostic] of [
      [
        'contract',
        'reverse-image',
        'foreign-image',
        [],
        /overlaps output .*foreign-image/,
      ],
      [
        'contract',
        'reverse-escaped-image',
        '!images',
        [],
        /overlaps output .*schema\.binpb/,
      ],
      [
        'adopt',
        'adopt-escaped-image',
        escapedAdoptionRoot,
        ['--entry=asyncapi.yaml'],
        /overlaps output .*schema\.binpb/,
      ],
      [
        'adopt',
        'reverse-codegen',
        adoptedRoot,
        ['--entry=asyncapi.yaml'],
        /overlaps output .*foreign-codegen/,
      ],
      [
        'contract',
        'nested-contract',
        modelRoot + '/generated/child',
        [],
        /overlaps output .*path-guard-models/,
      ],
      [
        'contract',
        'node_modules',
        'reserved-contract',
        [],
        /bundle output .* outside reserved directories/,
      ],
    ] as const) {
      const before = await snapshot(workspace);
      await expect(
        nx([
          'generate',
          plugin + ':' + kind,
          '--name=' + projectName,
          '--directory=' + directory,
          ...extra,
          '--no-interactive',
        ]),
      ).rejects.toThrow(diagnostic);
      await expect(
        access(join(workspace, directory, 'project.json')),
      ).rejects.toMatchObject({
        code: 'ENOENT',
      });
      expect(await snapshot(workspace)).toBe(before);
      expect(JSON.parse((await show()).stdout)).toEqual(JSON.parse(baseline));
    }
    const showOwner = async () =>
      JSON.parse(
        (await nx(['show', 'project', 'inferred-fixture', '--json'])).stdout,
      );
    const identitySibling = 'identity-sibling';
    const nativeEntry = 'native-event.yaml';
    const document =
      'asyncapi: 3.0.0\ninfo: { title: Native Event, version: 1.0.0 }\nchannels: {}\n';
    await writeFile(join(inferred, nativeEntry), document);
    const graphBeforeIdentityCheck = await showOwner();
    expect(graphBeforeIdentityCheck.root).toBe('inferred-fixture');
    const beforeIdentityCheck = await snapshot(workspace);
    try {
      for (const [kind, proposedName, directory, extra, diagnostic] of [
        [
          'contract',
          'other-owner',
          'inferred-fixture',
          [],
          /already contains project "inferred-fixture"/,
        ],
        [
          'contract',
          'inferred-fixture',
          identitySibling,
          [],
          /Project "inferred-fixture" already exists at "inferred-fixture"/,
        ],
        [
          'contract',
          'inferred-fixture',
          'inferred-fixture',
          [],
          /Project "inferred-fixture" already exists at "inferred-fixture"/,
        ],
        [
          'models',
          'other-owner',
          'virtual-owner',
          ['--contract=' + modelContract, '--language=go', '--package=events'],
          /already contains project "virtual-owner"/,
        ],
        [
          'models',
          'nested-owner',
          'virtual-owner/child',
          ['--contract=' + modelContract, '--language=go', '--package=events'],
          /overlaps project "virtual-owner"/,
        ],
        [
          'adopt',
          'other-owner',
          'inferred-fixture',
          ['--entry=' + nativeEntry],
          /already contains project "inferred-fixture"/,
        ],
      ] as const) {
        await expect(
          nx([
            'generate',
            plugin + ':' + kind,
            '--name=' + proposedName,
            '--directory=' + directory,
            ...extra,
            '--no-interactive',
          ]),
        ).rejects.toThrow(diagnostic);
      }
      expect(await snapshot(workspace)).toBe(beforeIdentityCheck);
      expect(await showOwner()).toEqual(graphBeforeIdentityCheck);
      await nx([
        'generate',
        plugin + ':contract',
        '--name=' + identitySibling,
        '--directory=' + identitySibling,
        '--no-interactive',
      ]);
      expect(JSON.parse((await show()).stdout)).toContain(identitySibling);
      await nx([
        'generate',
        plugin + ':adopt',
        '--project=inferred-fixture',
        '--entry=' + nativeEntry,
        '--no-interactive',
      ]);
      const adopted = await showOwner();
      expect(adopted).toMatchObject({
        root: 'inferred-fixture',
        tags: expect.arrayContaining(['fixture-owned']),
        metadata: { asyncapi: { entry: nativeEntry } },
        targets: { image: graphBeforeIdentityCheck.targets.image },
      });
      expect(await readFile(join(inferred, nativeEntry), 'utf8')).toBe(
        document,
      );
    } finally {
      await rm(join(inferred, 'project.json'), { force: true });
      await rm(join(workspace, identitySibling), {
        recursive: true,
        force: true,
      });
    }
    const registerPath = join(inferred, 'register.cjs');
    const priorRegistration = await readFile(registerPath, 'utf8');
    const governanceManifest = join(
      workspace,
      'asyncapi-governance',
      'project.json',
    );
    const savedGovernance = await readFile(governanceManifest);
    await rm(governanceManifest);
    await rmdir(dirname(governanceManifest));
    try {
      await writeFile(
        registerPath,
        priorRegistration.replace(
          "name: 'virtual-owner', root: 'virtual-owner'",
          "name: 'asyncapi-governance', root: 'virtual-owner'",
        ),
      );
      const beforeGovernance = await snapshot(workspace);
      const governanceGraph = (await show()).stdout;
      await expect(
        nx([
          'generate',
          plugin + ':init',
          '--governance',
          '--skipInstall',
          '--skipFormat',
          '--no-interactive',
        ]),
      ).rejects.toThrow(/asyncapi-governance.*already in use/);
      expect(await snapshot(workspace)).toBe(beforeGovernance);
      expect(JSON.parse((await show()).stdout)).toEqual(
        JSON.parse(governanceGraph),
      );
    } finally {
      await writeFile(registerPath, priorRegistration);
      await mkdir(dirname(governanceManifest), { recursive: true });
      await writeFile(governanceManifest, savedGovernance);
    }

    const modelEntry = join(workspace, modelRoot, nativeEntry);
    await writeFile(modelEntry, document);
    const beforeMixedRole = await snapshot(workspace);
    await expect(
      nx([
        'generate',
        plugin + ':adopt',
        '--project=' + modelRoot,
        '--entry=' + nativeEntry,
        '--no-interactive',
      ]),
    ).rejects.toThrow(/contains an AsyncAPI codegen manifest/);
    expect(await snapshot(workspace)).toBe(beforeMixedRole);
    expect(JSON.parse((await show()).stdout)).toContain(modelRoot);
    await rm(modelEntry);

    const priorNxJson = await readFile(nxJson, 'utf8');
    const peer = './inferred-fixture/register.cjs';
    const adoptInferred = () =>
      nx([
        'generate',
        plugin + ':adopt',
        '--project=inferred-fixture',
        '--entry=' + nativeEntry,
        '--no-interactive',
      ]);
    try {
      await writeFile(
        registerPath,
        priorRegistration.replace(
          'targets: { image:',
          'targets: { bundle: { inputs: [] }, image:',
        ),
      );
      await writeFile(
        nxJson,
        JSON.stringify({ ...config, plugins: [{ plugin }, peer] }),
      );
      const beforeUnsafeAdopt = await snapshot(workspace);
      const unsafeGraph = await showOwner();
      await expect(adoptInferred()).rejects.toThrow(
        /prospective Nx project graph is invalid/,
      );
      expect(await snapshot(workspace)).toBe(beforeUnsafeAdopt);
      expect(await showOwner()).toEqual(unsafeGraph);

      await writeFile(
        nxJson,
        JSON.stringify({ ...config, plugins: [peer, { plugin }] }),
      );
      await adoptInferred();
      expect(await showOwner()).toMatchObject({
        metadata: { asyncapi: { entry: nativeEntry } },
        targets: { bundle: { executor: plugin + ':bundle' } },
      });
    } finally {
      await rm(join(inferred, 'project.json'), { force: true });
      await writeFile(registerPath, priorRegistration);
      await writeFile(nxJson, priorNxJson);
    }
    const activePlugins = await readFile(nxJson, 'utf8');
    await writeFile(
      nxJson,
      JSON.stringify({
        ...config,
        plugins: ['./inferred-fixture/register.cjs'],
      }),
    );
    const beforeUnregistered = await snapshot(workspace);
    const unregisteredGraph = JSON.parse((await show()).stdout);
    await expect(
      nx([
        'generate',
        plugin + ':models',
        '--name=unregistered-models',
        '--contract=' + modelContract,
        '--language=go',
        '--package=events',
        '--directory=foreign-codegen/ports/unregistered-models',
        '--no-interactive',
      ]),
    ).rejects.toThrow(/overlaps output .*foreign-codegen/);
    expect(await snapshot(workspace)).toBe(beforeUnregistered);
    expect(JSON.parse((await show()).stdout)).toEqual(unregisteredGraph);
    await writeFile(nxJson, activePlugins);

    const authoredProject = join(
      workspace,
      'contracts/asyncapi',
      modelContract,
      'project.json',
    );
    const authored = JSON.parse(await readFile(authoredProject, 'utf8'));
    await writeFile(
      authoredProject,
      JSON.stringify({ ...authored, name: 'node_modules' }),
    );
    await expect(show()).rejects.toThrow(
      /bundle output .* outside reserved directories/,
    );
  } finally {
    await writeFile(nxJson, original);
    await rm(root, { recursive: true, force: true });
    await rm(inferred, { recursive: true, force: true });
    await rm(join(workspace, '!images'), { recursive: true, force: true });
    await rm(join(workspace, 'foreign-codegen'), {
      recursive: true,
      force: true,
    });
    await rm(join(workspace, 'contracts/asyncapi', modelContract), {
      recursive: true,
      force: true,
    });
    await rm(join(workspace, modelRoot), { recursive: true, force: true });
  }
}

async function verifyBracketedModelRestore(
  workspace: string,
  nx: NxRun,
  args: string[],
) {
  const root = 'bracketed/model[v1]';
  const lookalike = join(workspace, 'bracketed/modelv/generated/manual.go');
  const output = join(workspace, root, 'generated');
  await mkdir(dirname(lookalike), { recursive: true });
  await writeFile(lookalike, 'package manual\n');
  await nx([
    ...args.filter((arg) => !arg.startsWith('--name=')),
    '--name=bracketed-model',
    '--directory=' + root,
  ]);
  const run = () =>
    nx(['run', 'bracketed-model:codegen', '--output-style=static']);
  await run();
  const before = await snapshot(output);
  expect(await readdir(output)).not.toHaveLength(0);
  await rm(output, { recursive: true });
  await writeFile(lookalike, 'package changed\n');
  expect((await run()).stdout).toMatch(
    /bracketed-model:codegen +\[local cache\]/,
  );
  expect(await snapshot(output)).toEqual(before);
  expect(await readFile(lookalike, 'utf8')).toBe('package changed\n');
}

async function verifyReservedGeneratedPaths(
  workspace: string,
  nx: NxRun,
  args: string[],
) {
  const show = () => nx(['show', 'projects', '--json']);
  const { stdout: baseline } = await show();
  const before = await snapshot(workspace);
  for (const directory of [
    '.nx/reserved-generation',
    'node_modules/reserved-generation',
  ]) {
    await expect(nx([...args, '--directory=' + directory])).rejects.toThrow(
      /generated output .* contains a reserved directory/,
    );
    await expect(access(join(workspace, directory))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await snapshot(workspace)).toBe(before);
    expect(JSON.parse((await show()).stdout)).toEqual(JSON.parse(baseline));
  }
}

async function verifyAuthoredReservedOutput(workspace: string, nx: NxRun) {
  const directory = join(workspace, '.nx', 'authored-models');
  await mkdir(directory, { recursive: true });
  const show = () => nx(['show', 'projects', '--json']);
  try {
    await writeFile(
      join(directory, 'project.json'),
      JSON.stringify({ name: 'authored-models' }),
    );
    expect(JSON.parse((await show()).stdout)).toContain('authored-models');
    const manifest = JSON.stringify({
      mode: 'models',
      language: 'go',
      package: 'events',
      contract: 'events',
    });
    const path = join(directory, 'asyncapi.codegen.json');
    await writeFile(path, manifest);
    await expect(show()).rejects.toThrow(
      /generated output .* contains a reserved directory/,
    );
    expect(await readFile(path, 'utf8')).toBe(manifest);
    await expect(access(join(directory, 'generated'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  expect(JSON.parse((await show()).stdout)).not.toContain('authored-models');
}

async function verifyGeneratedDefaults(
  workspace: string,
  nx: NxRun,
  args: string[],
) {
  const path = join(workspace, 'nx.json');
  const original = await readFile(path, 'utf8');
  const config = JSON.parse(original);
  const graph = JSON.parse((await nx(['show', 'projects', '--json'])).stdout);
  const name = args.find((arg) => arg.startsWith('--name='))?.slice(7);
  if (!name) throw new Error('Expected a named generation fixture.');
  const selector = 'name:.' + name.slice(1);
  const hiddenArgs = [...args, '--directory=.generated/' + name];
  const hiddenSelector = 'directory:**/' + name;
  const shapeDiagnostic = /must retain the AsyncAPI codegen executor/;
  const cases = [
    { override: { outputs: [] }, diagnostic: shapeDiagnostic },
    { override: { dependsOn: [] }, diagnostic: shapeDiagnostic },
    {
      override: { continuous: true, cache: false },
      diagnostic: shapeDiagnostic,
    },
  ];
  const scopedCases = [
    {
      override: [{ filter: { projects: [selector] }, outputs: [] }],
      diagnostic: shapeDiagnostic,
    },
    {
      override: [{ filter: { projects: [hiddenSelector] }, inputs: [] }],
      diagnostic: name + ':codegen must retain the inferred AsyncAPI inputs',
    },
  ];
  for (const { override, diagnostic } of [
    ...cases,
    ...(nxVersion.startsWith('24.') ? scopedCases : []),
  ]) {
    config.targetDefaults = {
      ...JSON.parse(original).targetDefaults,
      '@hao-nx-toolkit/asyncapi:codegen': override,
    };
    await writeFile(path, JSON.stringify(config));
    const before = await snapshot(workspace);
    await expect(nx(hiddenArgs)).rejects.toThrow(diagnostic);
    expect(await snapshot(workspace)).toBe(before);
    expect(
      JSON.parse((await nx(['show', 'projects', '--json'])).stdout),
    ).toEqual(graph);
  }
  config.targetDefaults = {
    ...JSON.parse(original).targetDefaults,
    '@hao-nx-toolkit/asyncapi:codegen': nxVersion.startsWith('24.')
      ? [
          {
            filter: { projects: [hiddenSelector] },
            inputs: ['...', '{projectRoot}/project.json'],
          },
        ]
      : { inputs: ['...', '{projectRoot}/project.json'] },
  };
  await writeFile(path, JSON.stringify(config));
  await nx([...hiddenArgs, '--dry-run']);
  await writeFile(path, original);
}

async function verifyContinuousCodegenRejected(workspace: string, nx: NxRun) {
  const path = join(workspace, 'nx.json');
  const original = await readFile(path, 'utf8');
  const config = JSON.parse(original);
  config.targetDefaults = {
    ...config.targetDefaults,
    '@hao-nx-toolkit/asyncapi:codegen': { continuous: true, cache: false },
  };
  await writeFile(path, JSON.stringify(config));
  try {
    await expect(nx(['show', 'projects', '--json'])).rejects.toThrow(
      /must retain the AsyncAPI codegen executor[\s\S]*run to completion/,
    );
  } finally {
    await writeFile(path, original);
  }
}

async function verifyRejectedGeneratedDirectory(
  workspace: string,
  nx: NxRun,
  args: string[],
  directories: string[],
): Promise<void> {
  const before = await snapshot(workspace);
  const graph = await nx(['show', 'projects', '--json']);
  for (const directory of directories) {
    await expect(nx([...args, '--directory=' + directory])).rejects.toThrow(
      /directory is in use/,
    );
    expect(await snapshot(workspace)).toBe(before);
    const current = await nx(['show', 'projects', '--json']);
    expect(JSON.parse(current.stdout)).toEqual(JSON.parse(graph.stdout));
  }
}

async function verifyModels(
  workspace: string,
  nx: NxRun,
  run: FixtureRun,
  local: NodeJS.Require,
): Promise<void> {
  const generate = (kind: string, ...args: string[]) =>
    nx([
      'generate',
      '@hao-nx-toolkit/asyncapi:' + kind,
      ...args,
      '--no-interactive',
    ]);
  await generate('contract', '--name=order-events', '--format=json');
  const source = join(
    workspace,
    'contracts',
    'asyncapi',
    'order-events',
    'asyncapi.json',
  );
  const document = JSON.parse(await readFile(source, 'utf8'));
  const messages = document.channels.statusChanged.messages;
  messages.StatusChanged.name = 'OrderCreated';
  messages.StatusChanged.payload = {
    title: 'OrderCreated',
    type: 'object',
    properties: {
      orderId: { type: 'string' },
      reservationId: { type: 'string' },
      sku: { type: 'string' },
      quantity: { type: 'integer', minimum: 1, maximum: 2147483647 },
      note: { type: 'string' },
      items: {
        type: 'array',
        items: {
          title: 'Item',
          type: 'object',
          properties: { sku: { type: 'string' } },
          required: ['sku'],
        },
      },
    },
    required: ['orderId', 'reservationId', 'sku', 'quantity', 'items'],
  };
  document.operations.receiveStatus = {
    ...document.operations.publishStatus,
    action: 'receive',
  };
  await writeFile(source, JSON.stringify(document));
  const localTemplate = join(workspace, 'tools/ports');
  await mkdir(localTemplate, { recursive: true });
  await writeFile(
    join(localTemplate, 'template.cjs'),
    "module.exports = () => ({ 'ports.go': 'package ports\\n' });\n",
  );
  await writeFile(
    join(localTemplate, 'parameters.schema.json'),
    JSON.stringify({
      type: 'object',
      additionalProperties: false,
      properties: {},
    }),
  );
  const templateArgs = [
    '--contract=order-events',
    '--name=sample-ports',
    '--template=tools/ports',
  ];
  await verifyRejectedGeneratedDirectory(
    workspace,
    nx,
    [
      'generate',
      '@hao-nx-toolkit/asyncapi:template',
      ...templateArgs,
      '--no-interactive',
    ],
    ['contracts/asyncapi/order-events/ports', 'contracts/asyncapi'],
  );
  const templateCommand = [
    'generate',
    '@hao-nx-toolkit/asyncapi:template',
    ...templateArgs,
    '--no-interactive',
  ];
  await verifyReservedGeneratedPaths(workspace, nx, templateCommand);
  await verifyGeneratedDefaults(workspace, nx, templateCommand);
  const hiddenTemplateArgs = [
    ...templateArgs,
    '--directory=.generated/sample-ports',
  ];
  await generate('template', ...hiddenTemplateArgs, '--dry-run');
  const portManifest = join(
    workspace,
    '.generated/sample-ports/asyncapi.codegen.json',
  );
  await expect(access(portManifest)).rejects.toThrow();
  await generate('template', ...hiddenTemplateArgs);
  expect(JSON.parse(await readFile(portManifest, 'utf8'))).toMatchObject({
    mode: 'template',
    template: 'tools/ports',
    contract: 'order-events',
    parameters: {},
  });
  const goArgs = [
    '--contract=order-events',
    '--name=order-go',
    '--language=go',
    '--package=events',
  ];
  await generate('models', ...goArgs, '--dry-run');
  const goRoot = join(workspace, 'libs/generated/asyncapi/order-go');
  await expect(access(goRoot)).rejects.toThrow();
  await generate('models', ...goArgs);
  expect(local('@asyncapi/modelina/package.json').version).toBe('5.10.1');
  const goManifest = await readFile(
    join(goRoot, 'asyncapi.codegen.json'),
    'utf8',
  );
  await generate('models', ...goArgs);
  expect(await readFile(join(goRoot, 'asyncapi.codegen.json'), 'utf8')).toBe(
    goManifest,
  );
  await generate(
    'models',
    '--contract=order-events',
    '--name=order-java',
    '--language=java',
    '--package=shop.events',
    '--generatedMode=ephemeral',
  );
  const graph = JSON.parse((await nx(['graph', '--print'])).stdout).graph;
  expect(graph.dependencies['order-go']).toContainEqual(
    expect.objectContaining({
      source: 'order-go',
      target: 'order-events',
      type: 'static',
    }),
  );
  const target = (name: string) =>
    nx(['run', name + ':codegen', '--output-style=static']);
  await target('sample-ports');
  expect(
    await readFile(join(dirname(portManifest), 'generated/ports.go'), 'utf8'),
  ).toContain('package ports');
  await target('order-go');
  const javaRoot = join(workspace, 'libs/generated/asyncapi/order-java');
  await verifyConsumer(workspace, nx, run);
  expect(await readFile(join(javaRoot, '.gitignore'), 'utf8')).toBe(
    '/generated/\n',
  );
  const output = join(goRoot, 'generated');
  const model = join(output, 'OrderCreated.go');
  const original = await readFile(model, 'utf8');
  expect(original).toContain('json:"reservationId"');
  await run('git', ['add', 'libs/generated/asyncapi/order-go/generated']);
  const index = (await run('git', ['ls-files', '--stage'])).stdout;
  const drift = () =>
    nx(['run', 'order-go:check-generated', '--output-style=static']);
  await drift();
  const missing = join(output, 'Item.go');
  const item = await readFile(missing);
  await rm(missing);
  await expect(drift()).rejects.toThrow(/Missing:.*Item[.]go/);
  await expect(access(missing)).rejects.toThrow();
  await writeFile(missing, item);
  await writeFile(model, original + '// edited\n');
  await expect(drift()).rejects.toThrow(/Modified:.*OrderCreated[.]go/);
  expect(await readFile(model, 'utf8')).toBe(original + '// edited\n');
  await writeFile(model, original);
  const stale = join(output, 'Old.go');
  await writeFile(stale, original);
  await expect(drift()).rejects.toThrow(/Unexpected:.*Old[.]go/);
  expect(await readFile(stale, 'utf8')).toBe(original);
  await rm(stale);
  await rm(output, { recursive: true });
  await expect(drift()).rejects.toThrow(/nx run order-go:codegen/);
  await expect(access(output)).rejects.toThrow();
  await target('order-go');
  await drift();
  const owner = join(goRoot, 'project.json');
  const projectConfiguration = await readFile(owner, 'utf8');
  try {
    await writeFile(
      owner,
      JSON.stringify({
        ...JSON.parse(projectConfiguration),
        targets: { 'check-generated': { cache: true, inputs: [] } },
      }),
    );
    await expect(drift()).rejects.toThrow(
      /must keep the AsyncAPI drift executor uncached/,
    );
  } finally {
    await writeFile(owner, projectConfiguration);
  }
  const generatedProject = JSON.parse(projectConfiguration);
  const withInputs = (inputs: string[]) =>
    writeFile(
      owner,
      JSON.stringify({
        ...generatedProject,
        targets: { ...generatedProject.targets, codegen: { inputs } },
      }),
    );
  try {
    await withInputs(['{projectRoot}/asyncapi.codegen.json']);
    await expect(target('order-go')).rejects.toThrow(
      /order-go:codegen must retain the inferred AsyncAPI inputs/,
    );
    expect(await readFile(model, 'utf8')).toBe(original);
    await withInputs(['...', '{projectRoot}/project.json']);
    await target('order-go');
    messages.StatusChanged.payload.properties.cacheProbe = { type: 'string' };
    await writeFile(source, JSON.stringify(document));
    await target('order-go');
    expect(await readFile(model, 'utf8')).toContain('json:"cacheProbe,');
  } finally {
    delete messages.StatusChanged.payload.properties.cacheProbe;
    await writeFile(source, JSON.stringify(document));
    await writeFile(owner, projectConfiguration);
    await target('order-go');
  }
  expect((await run('git', ['ls-files', '--stage'])).stdout).toBe(index);
  const handWritten = join(output, 'manual.go');
  await writeFile(handWritten, 'package events\n');
  await expect(target('order-go')).rejects.toThrow(/Unmanaged entry/);
  expect(await readFile(handWritten, 'utf8')).toBe('package events\n');
  await rm(handWritten);
  await rm(output, { recursive: true });
  const restore = await target('order-go');
  expect(restore.stdout).toMatch(/order-go:codegen +\[local cache\]/);
  expect(await readFile(model, 'utf8')).toBe(original);
  expect(await readFile(missing)).toEqual(item);
  await target('sample-ports');
  const modelina = local.resolve('@asyncapi/modelina');
  const executable = await readFile(modelina);
  try {
    await writeFile(
      modelina,
      Buffer.concat([executable, Buffer.from('\n// identity check\n')]),
    );
    expect((await target('order-go')).stdout).not.toMatch(
      /order-go:codegen +\[local cache\]/,
    );
    expect((await target('sample-ports')).stdout).toMatch(
      /sample-ports:codegen +\[(?:local cache|existing outputs match the cache)/,
    );
  } finally {
    await writeFile(modelina, executable);
  }
  const configFile = join(goRoot, 'asyncapi.codegen.json');
  const configuration = JSON.parse(goManifest);
  configuration.package = 'changed';
  try {
    await writeFile(configFile, JSON.stringify(configuration));
    expect((await target('order-go')).stdout).not.toMatch(
      /order-go:codegen +\[local cache\]/,
    );
    expect(await readFile(model, 'utf8')).toContain('package changed');
  } finally {
    await writeFile(configFile, goManifest);
    await target('order-go');
  }
  messages.Conflicting = {
    name: 'Conflicting',
    payload: {
      title: 'OrderCreated',
      type: 'object',
      properties: { different: { type: 'boolean' } },
    },
  };
  await writeFile(source, JSON.stringify(document));
  await expect(target('order-go')).rejects.toThrow(
    /conflicting AsyncAPI payload name/,
  );
  expect(await readFile(model, 'utf8')).toBe(original);
  expect(
    (await readdir(goRoot)).filter((entry) => entry.startsWith('.asyncapi-')),
  ).toEqual([]);
  delete messages.Conflicting;
  await writeFile(source, JSON.stringify(document));
  const javaPackage = join(javaRoot, 'generated', 'shop', 'events');
  await access(join(javaPackage, 'OrderCreated.java'));
  if (process.env.TOOLKIT_E2E_MODEL_INTEROP === '1') {
    await roundTripModels(workspace, javaPackage, run);
  }
  await verifyPorts(
    workspace,
    nx,
    run,
    async (operations) => {
      document.operations = operations;
      await writeFile(source, JSON.stringify(document));
    },
    document.operations,
  );
}

async function verifyConsumer(workspace: string, nx: NxRun, run: FixtureRun) {
  const root = join(workspace, 'consumer');
  await mkdir(root, { recursive: true });
  const project = join(root, 'project.json');
  const command = 'node consumer/read.cjs';
  await writeFile(
    project,
    JSON.stringify({
      name: 'orders-consumer',
      targets: {
        build: { command, cache: true, inputs: ['default'] },
        test: { command, cache: true },
      },
    }),
  );
  await writeFile(
    join(root, 'read.cjs'),
    [
      "const { readFileSync } = require('node:fs');",
      "const source = readFileSync('libs/generated/asyncapi/order-java/generated/shop/events/OrderCreated.java', 'utf8');",
      "console.log(source.includes('shippingAddress') ? 'shipping field present' : 'shipping field absent');",
    ].join('\n'),
  );
  const connect = (...other: string[]) =>
    nx([
      'generate',
      '@hao-nx-toolkit/asyncapi:connect',
      '--consumer=orders-consumer',
      '--generated=order-java',
      '--no-interactive',
      ...other,
    ]);
  const original = await readFile(project, 'utf8');
  await connect('--dry-run');
  expect(await readFile(project, 'utf8')).toBe(original);
  await expect(connect('--targets=absent')).rejects.toThrow(
    /no target "absent"/,
  );
  expect(await readFile(project, 'utf8')).toBe(original);
  await connect();
  const connected = await readFile(project, 'utf8');
  await connect();
  expect(await readFile(project, 'utf8')).toBe(connected);
  const graph = JSON.parse((await nx(['graph', '--print'])).stdout).graph;
  expect(graph.dependencies['orders-consumer']).toContainEqual(
    expect.objectContaining({ target: 'order-java' }),
  );
  expect(graph.nodes['order-java'].data.targets).not.toHaveProperty(
    'check-generated',
  );
  await run('git', ['init', '-q']);
  const generated = 'libs/generated/asyncapi/order-java';
  const file = generated + '/generated/shop/events/OrderCreated.java';
  expect((await run('git', ['check-ignore', file])).stdout).toBe(file);
  await run('git', [
    'add',
    'nx.json',
    'package.json',
    'package-lock.json',
    'consumer',
    'contracts/asyncapi/order-events',
    generated,
  ]);
  await run('git', [
    '-c',
    'user.name=Contract Fixture',
    '-c',
    'user.email=fixture@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Configure ephemeral consumer',
  ]);
  const temporary = await mkdtemp(join(tmpdir(), 'asyncapi-clean-clone-'));
  const clone = join(temporary, 'workspace');
  try {
    await run('git', ['clone', '--quiet', '--', workspace, clone]);
    await expect(access(join(clone, file))).rejects.toThrow();
    await cp(join(workspace, 'asyncapi.tgz'), join(clone, 'asyncapi.tgz'));
    await run('npm', ['ci', '--no-audit', '--no-fund'], clone);
    const build = () =>
      run(
        process.execPath,
        [
          join(clone, 'node_modules/nx/dist/bin/nx.js'),
          'run',
          'orders-consumer:build',
          '--output-style=static',
        ],
        clone,
      );
    const first = await build();
    expect(first.stdout).toContain('shipping field absent');
    const generatedBefore = await readFile(join(clone, file));
    const again = await build();
    expect(again.stdout).toMatch(/orders-consumer:build +\[local cache\]/);
    const input = join(clone, 'contracts/asyncapi/order-events/asyncapi.json');
    const document = JSON.parse(await readFile(input, 'utf8'));
    document.channels.statusChanged.messages.StatusChanged.payload.properties.shippingAddress =
      { type: 'string' };
    await writeFile(input, JSON.stringify(document));
    const changed = await build();
    expect(changed.stdout).toContain('shipping field present');
    expect(changed.stdout).not.toMatch(
      /orders-consumer:build +\[local cache\]/,
    );
    expect(await readFile(join(clone, file))).not.toEqual(generatedBefore);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  await nx(['run', 'order-java:codegen', '--output-style=static']);
  const inline = (
    kind: string,
    name: string,
    consumer: string,
    options: string[],
  ) =>
    nx([
      'generate',
      '@hao-nx-toolkit/asyncapi:' + kind,
      '--contract=order-events',
      '--name=' + name,
      '--consumer=' + consumer,
      '--no-interactive',
      ...options,
    ]);
  const modelArgs = ['--language=go', '--package=linked'];
  const name = 'inline-models';
  const place = join(workspace, 'libs/generated/asyncapi', name);
  await expect(inline('models', name, 'absent', modelArgs)).rejects.toThrow(
    /does not exist/,
  );
  await expect(access(place)).rejects.toThrow();
  await inline('models', name, 'orders-consumer', [...modelArgs, '--dry-run']);
  await expect(access(place)).rejects.toThrow();
  expect(await readFile(project, 'utf8')).toBe(connected);
  await inline('models', name, 'orders-consumer', modelArgs);
  const consumerConfiguration = await readFile(project, 'utf8');
  await cp(join(workspace, 'tools/ports'), join(root, 'template'), {
    recursive: true,
  });
  await expect(
    inline('template', 'inline-cycle', 'orders-consumer', [
      '--template=consumer/template',
    ]),
  ).rejects.toThrow(/would create a project dependency cycle/);
  expect(await readFile(project, 'utf8')).toBe(consumerConfiguration);
  await expect(
    access(join(workspace, 'libs/generated/asyncapi/inline-cycle')),
  ).rejects.toThrow();
  await inline('template', 'inline-ports', 'orders-consumer', [
    '--template=tools/ports',
  ]);
  const linked = JSON.parse((await nx(['graph', '--print'])).stdout).graph;
  expect(linked.dependencies['orders-consumer']).toEqual(
    expect.arrayContaining(
      [name, 'inline-ports', 'order-java'].map((target) =>
        expect.objectContaining({ target }),
      ),
    ),
  );
}

async function verifyPorts(
  workspace: string,
  nx: NxRun,
  run: FixtureRun,
  updateOperations: (operations: Record<string, unknown>) => Promise<void>,
  operations: Record<string, unknown>,
) {
  const modelPath =
    'example.com/contracts/libs/generated/asyncapi/order-go/generated';
  const templateSource = join(
    repository,
    'examples/asyncapi-only/templates/go-ports',
  );
  const output = (name: string) =>
    join(workspace, 'libs/generated/asyncapi', name, 'generated', 'ports.go');
  const target = (name: string) =>
    nx(['run', name + ':codegen', '--output-style=static']);
  const setup = async (role: string) => {
    await cp(templateSource, join(workspace, 'tools', role), {
      recursive: true,
    });
    const generate = (roleValue: string) =>
      nx([
        'generate',
        '@hao-nx-toolkit/asyncapi:template',
        '--contract=order-events',
        '--name=' + role,
        '--template=tools/' + role,
        '--modelProject=order-go',
        '--parameters=' +
          JSON.stringify({
            package: role,
            role: roleValue,
            modelImport: modelPath,
          }),
        '--no-interactive',
      ]);
    await expect(generate('unknown')).rejects.toThrow(
      /Invalid template parameter "role"/,
    );
    await expect(
      access(join(dirname(output(role)), '../asyncapi.codegen.json')),
    ).rejects.toThrow();
    await generate(role);
    await target(role);
  };
  await setup('publisher');
  await setup('handler');
  const publisher = await readFile(output('publisher'), 'utf8');
  const handler = await readFile(output('handler'), 'utf8');
  expect(publisher).toContain(
    'PublishOrderCreated(ctx context.Context, event models.OrderCreated) error',
  );
  expect(publisher).not.toContain('OnOrderCreated');
  expect(handler).toContain(
    'OnOrderCreated(ctx context.Context, event models.OrderCreated) error',
  );
  expect(handler).not.toContain('PublishOrderCreated');

  const graph = JSON.parse((await nx(['graph', '--print'])).stdout).graph;
  for (const name of ['publisher', 'handler']) {
    expect(
      graph.dependencies[name]
        .map((edge: { target: string }) => edge.target)
        .sort(),
    ).toEqual(['order-events', 'order-go']);
  }

  const template = join(workspace, 'tools/publisher/template.cjs');
  const original = await readFile(template, 'utf8');
  await writeFile(
    template,
    original.replace("'ports.go': [", "'ports.go': [ '// Updated template',"),
  );
  expect((await target('handler')).stdout).toMatch(
    /handler:codegen +\[local cache\]/,
  );
  expect((await target('order-go')).stdout).toMatch(
    /order-go:codegen +\[local cache\]/,
  );
  await target('publisher');
  const modified = await readFile(output('publisher'), 'utf8');
  expect(modified).toContain('// Updated template');
  expect(await readFile(output('handler'), 'utf8')).toBe(handler);

  await updateOperations({
    ...operations,
    duplicateSend: operations['publishStatus'],
  });
  await expect(target('publisher')).rejects.toThrow(
    /Duplicate Go ports message "OrderCreated"/,
  );
  expect(await readFile(output('publisher'), 'utf8')).toBe(modified);
  await updateOperations(operations);

  if (process.env.TOOLKIT_E2E_MODEL_INTEROP === '1') {
    await writeFile(
      join(workspace, 'ports_test.go'),
      String.raw`package main

import (
  "bytes"
  "context"
  "encoding/json"
  "testing"
  models "${modelPath}"
  "example.com/contracts/libs/generated/asyncapi/handler/generated"
  "example.com/contracts/libs/generated/asyncapi/publisher/generated"
)

type jsonLines struct { bytes.Buffer }
func (out *jsonLines) PublishOrderCreated(_ context.Context, event models.OrderCreated) error {
  return json.NewEncoder(out).Encode(event)
}

type receiver struct { order string }
func (r *receiver) OnOrderCreated(_ context.Context, event models.OrderCreated) error {
  r.order = event.OrderId
  return nil
}

var _ publisher.OrderEventPublisher = (*jsonLines)(nil)
var _ handler.OrderEventHandler = (*receiver)(nil)

func TestPublisherAndHandler(t *testing.T) {
  var output jsonLines
  event := models.OrderCreated{OrderId: "ORDER-42"}
  if err := output.PublishOrderCreated(context.Background(), event); err != nil { t.Fatal(err) }
  if !bytes.HasSuffix(output.Bytes(), []byte("\n")) { t.Fatal("missing JSONL newline") }
  var decoded models.OrderCreated
  if err := json.Unmarshal(output.Bytes(), &decoded); err != nil { t.Fatal(err) }
  var consumer receiver
  if err := consumer.OnOrderCreated(context.Background(), decoded); err != nil { t.Fatal(err) }
  if consumer.order != "ORDER-42" { t.Fatalf("wrong order: %s", consumer.order) }
}
`,
    );
    await run('go', ['test', '-count=1', './...']);
  }
}

async function roundTripModels(
  workspace: string,
  javaPackage: string,
  run: FixtureRun,
): Promise<void> {
  const fixture = join(import.meta.dirname, 'fixtures', 'models');
  const classes = join(workspace, 'classes');
  await mkdir(classes);
  const classpathFile = join(workspace, 'classpath');
  await run('mvn', [
    '-B',
    '-f',
    join(fixture, 'pom.xml'),
    'org.apache.maven.plugins:maven-dependency-plugin:3.11.0:build-classpath',
    '-Dmdep.outputFile=' + classpathFile,
  ]);
  const classpath = (await readFile(classpathFile, 'utf8')).trim();
  await run('javac', [
    '-encoding',
    'UTF-8',
    '-cp',
    classpath,
    '-d',
    classes,
    ...(await readdir(javaPackage))
      .filter((file) => file.endsWith('.java'))
      .map((file) => join(javaPackage, file)),
    join(fixture, 'ModelRoundTrip.java'),
  ]);
  await writeFile(
    join(workspace, 'go.mod'),
    'module example.com/contracts\n\ngo 1.26.2\n',
  );
  await writeFile(
    join(workspace, 'main.go'),
    await readFile(join(fixture, 'main.go')),
  );
  const binary = join(
    workspace,
    'models' + (process.platform === 'win32' ? '.exe' : ''),
  );
  await run('go', ['build', '-o', binary, '.']);
  const event = {
    orderId: 'ORD-1001',
    reservationId: 'RES-1001',
    sku: 'SKU-42',
    quantity: 2,
    items: [{ sku: 'SKU-42' }],
  };
  for (const payload of [
    event,
    { ...event, note: '出貨測試' },
    { ...event, note: '' },
  ]) {
    const options = {
      cwd: workspace,
      timeout: 30_000,
      env: { JAVA_TOOL_OPTIONS: '-Dfile.encoding=UTF-8' },
    };
    const go = await execa(binary, [], {
      ...options,
      input: JSON.stringify(payload),
    });
    expect(JSON.parse(go.stdout)).toEqual(payload);
    const java = await execa(
      'java',
      ['-cp', classes + delimiter + classpath, 'ModelRoundTrip'],
      { ...options, input: go.stdout },
    );
    const reverse = await execa(binary, [], { ...options, input: java.stdout });
    expect(JSON.parse(reverse.stdout)).toEqual({
      ...payload,
      orderId: 'ORD-1002',
    });
  }
}

async function verifyAddresslessCompatibility(
  workspace: string,
  nx: NxRun,
  plugin: string,
) {
  const project = 'addressless-events';
  await nx([
    'generate',
    plugin + ':contract',
    '--name=' + project,
    '--format=json',
    '--no-interactive',
  ]);
  const entry = join(workspace, 'contracts/asyncapi', project, 'asyncapi.json');
  const bundle = join(
    workspace,
    'dist/contracts/asyncapi',
    project,
    'asyncapi.yaml',
  );
  const baseline = 'addressless-baseline.yaml';
  const compare = () =>
    nx([
      'run',
      project + ':breaking',
      '--baselineFile=' + baseline,
      '--payloadAnalyzer=none',
      '--format=json',
      '--output-style=static',
    ]);
  for (const address of [undefined, null]) {
    const eventChannel = {
      address,
      servers: [{ $ref: '#/servers/east' }],
      messages: {
        updated: {
          name: 'Updated',
          payload: {
            type: 'object',
            required: ['description'],
            properties: { description: { type: 'string' } },
          },
        },
      },
    };
    const document = {
      asyncapi: '3.0.0',
      info: { title: 'Status events', version: '1.0.0' },
      servers: { east: { host: 'east.example.com:9092', protocol: 'kafka' } },
      channels: {
        events: eventChannel,
        alternate: structuredClone(eventChannel),
      },
      operations: {
        publish: {
          action: 'send',
          channel: { $ref: '#/channels/events' },
          messages: [{ $ref: '#/channels/events/messages/updated' }],
        },
      },
    };
    await writeFile(entry, JSON.stringify(document));
    await nx(['run', project + ':bundle', '--output-style=static']);
    await cp(bundle, join(workspace, baseline));

    const optionalField = structuredClone(document);
    Object.assign(optionalField.servers.east, {
      description: 'Primary broker',
    });
    const payload = optionalField.channels.events.messages.updated.payload;
    Object.assign(payload, { description: 'Published status' });
    Object.assign(payload.properties, { summary: { type: 'string' } });
    await writeFile(entry, JSON.stringify(optionalField));
    const optionalEdit = compare();
    await expect(optionalEdit).rejects.toThrow(
      /\/channels\/events\/messages\/updated\/payload\/properties\/summary[\s\S]*classified as unclassified/,
    );
    await expect(optionalEdit).rejects.toThrow(
      /\/servers\/east\/description[\s\S]*classified as non-breaking/,
    );

    const incompatible = structuredClone(document);
    incompatible.channels.events.messages.updated.payload.properties.description.type =
      'integer';
    await writeFile(entry, JSON.stringify(incompatible));
    await expect(compare()).rejects.toThrow(
      /\/channels\/events\/messages\/updated\/payload\/properties\/description\/type[\s\S]*classified as unclassified/,
    );

    const redirected = structuredClone(document);
    redirected.operations.publish.channel.$ref = '#/channels/alternate';
    redirected.operations.publish.messages[0].$ref =
      '#/channels/alternate/messages/updated';
    await writeFile(entry, JSON.stringify(redirected));
    await expect(compare()).rejects.toThrow(
      /\/operations\/publish\/channel\/x-parser-unique-object-id[\s\S]*classified as unclassified/,
    );
  }
}

async function verifyCompatibility(
  workspace: string,
  nx: (args: string[]) => PromiseLike<{ stdout: string }>,
  git: (args: string[]) => PromiseLike<{ stdout: string }>,
) {
  const project = 'modular-yaml';
  const originalRoot = 'contracts/asyncapi/' + project;
  const historicalRoot = 'contracts/asyncapi/modular events';
  const oldEntry = historicalRoot + '/event contract.yaml';
  await rename(join(workspace, originalRoot), join(workspace, historicalRoot));
  await rename(
    join(workspace, historicalRoot, 'asyncapi.yaml'),
    join(workspace, oldEntry),
  );
  const projectFile = join(workspace, historicalRoot, 'project.json');
  const config = JSON.parse(await readFile(projectFile, 'utf8'));
  config.metadata.asyncapi.entry = 'event contract.yaml';
  await writeFile(projectFile, JSON.stringify(config));
  const bundle = 'dist/contracts/asyncapi/' + project + '/asyncapi.yaml';
  const archive = 'release-baseline.yaml';
  await cp(join(workspace, bundle), join(workspace, archive));
  const compare = (...options: string[]) =>
    nx([
      'run',
      project + ':breaking',
      '--format=json',
      '--output-style=static',
      ...options,
    ]);
  expect((await compare('--baselineFile=' + archive)).stdout).toContain(
    '"status": "pass"',
  );

  await git(['init', '-q']);
  const payload = 'shared/shared-status.json';
  const commit = (message: string) =>
    git([
      '-c',
      'user.name=Contract Fixture',
      '-c',
      'user.email=fixture@example.com',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-qm',
      message,
    ]);
  // Earlier consumer tests tracked a full install fixture. Reset only this
  // temporary repository's index to construct independent historical inventories.
  const previousHistory = (await git(['rev-parse', 'HEAD'])).stdout;
  await git(['read-tree', '--empty']);
  await commit('Before AsyncAPI enrollment');
  const unregistered = (await git(['rev-parse', 'HEAD'])).stdout;
  await expect(
    compare('--against=' + unregistered, '--onMissingBaseline=skip-new'),
  ).rejects.toThrow('has no AsyncAPI plugin registration');
  await expect(
    nx([
      'run',
      'asyncapi-governance:check-deletions',
      '--against=' + unregistered,
      '--output-style=static',
    ]),
  ).rejects.toThrow('has no AsyncAPI plugin registration');
  await git(['add', 'nx.json']);
  await commit('Enrolled with an empty inventory');
  const emptyBaseline = (await git(['rev-parse', 'HEAD'])).stdout;
  expect(
    (
      await compare(
        '--against=' + emptyBaseline,
        '--onMissingBaseline=skip-new',
      )
    ).stdout,
  ).toContain('skipped-new');
  expect(
    (
      await nx([
        'run',
        'legacy-events:breaking',
        '--against=' + emptyBaseline,
        '--format=json',
        '--output-style=static',
      ])
    ).stdout,
  ).toContain('skipped-new');
  await git(['read-tree', previousHistory]);
  await git(['add', 'nx.json', historicalRoot, payload, 'services/legacy']);
  await commit('Original contract');
  const base = (await git(['rev-parse', 'HEAD'])).stdout;
  const index = (await git(['ls-files', '--stage'])).stdout;
  const newEntry = historicalRoot + '/relocated.yaml';
  await rename(join(workspace, oldEntry), join(workspace, newEntry));
  config.metadata.asyncapi.entry = 'relocated.yaml';
  await writeFile(projectFile, JSON.stringify(config));
  const against = '--against=' + base;
  expect((await compare(against)).stdout).toContain('"status": "pass"');
  await git(['update-ref', 'refs/heads/compatibility-base', base]);
  expect((await compare('--against=compatibility-base')).stdout).toContain(
    '"status": "pass"',
  );
  const originalPayload = await readFile(join(workspace, payload), 'utf8');
  const changedPayload = JSON.parse(originalPayload);
  changedPayload.properties.status.type = 'string';
  await writeFile(join(workspace, payload), JSON.stringify(changedPayload));
  const beforeFile = 'reports/git.json';
  const archiveFile = 'reports/artifact.json';
  await expect(compare(against, '--reportFile=' + beforeFile)).rejects.toThrow(
    '/payload/properties/status/type',
  );
  await expect(
    compare('--baselineFile=' + archive, '--reportFile=' + archiveFile),
  ).rejects.toThrow('/payload/properties/status/type');
  const readReport = async (path: string) =>
    JSON.parse(
      await readFile(
        join(
          workspace,
          path.replace(/\.json$/, '.asyncapi-' + project + '.json'),
        ),
        'utf8',
      ),
    );
  expect((await readReport(beforeFile)).findings).toEqual(
    (await readReport(archiveFile)).findings,
  );
  await writeFile(join(workspace, payload), originalPayload);
  await expect(
    compare('--against=missing-baseline', '--policy.mode=warn'),
  ).rejects.toThrow('Run git fetch');
  await writeFile(join(workspace, 'corrupt.yaml'), 'asyncapi: [');
  await expect(
    compare('--baselineFile=corrupt.yaml', '--policy.mode=warn'),
  ).rejects.toThrow('corrupt.yaml');
  await writeFile(join(workspace, 'v2.yaml'), 'asyncapi: 2.6.0\n');
  await expect(
    compare('--baselineFile=v2.yaml', '--policy.mode=warn'),
  ).rejects.toThrow(/v2.yaml.*must declare asyncapi: 3.0.0/);
  await writeFile(
    join(workspace, 'external.yaml'),
    'asyncapi: 3.0.0\nchannels: { status: { $ref: ./linked.yaml } }\n',
  );
  const externalReportFile = 'reports/external-reference.json';
  await expect(
    compare(
      '--baselineFile=external.yaml',
      '--policy.mode=warn',
      '--reportFile=' + externalReportFile,
    ),
  ).rejects.toMatchObject({ exitCode: 1 });
  expect(await readReport(externalReportFile)).toMatchObject({
    policy: { mode: 'warn' },
    status: 'error',
    decision: 'fail',
    success: false,
    findings: [
      {
        classification: 'error',
        action: 'fail',
        ruleId: 'comparison-error',
        message:
          'AsyncAPI bundle "external.yaml" has an external reference "linked.yaml". Supply a self-contained bundle.',
      },
    ],
  });
  const check = (...args: string[]) =>
    nx([
      'run',
      'asyncapi-governance:check-deletions',
      against,
      '--output-style=static',
      ...args,
    ]);
  expect((await check()).stdout).toContain('asyncapi-governance: pass');
  const packagePath = join(workspace, 'services/legacy/package.json');
  const packageBytes = await readFile(packagePath, 'utf8');
  const packageManifest = JSON.parse(packageBytes);
  delete packageManifest.nx.metadata.asyncapi;
  await writeFile(packagePath, JSON.stringify(packageManifest));
  await expect(check('--policy.mode=warn')).rejects.toThrow(
    /contract-removed \/projects\/legacy-events/,
  );
  await writeFile(packagePath, packageBytes);
  config.metadata = {};
  await writeFile(projectFile, JSON.stringify(config));
  await expect(check()).rejects.toThrow('contract-removed');
  await expect(compare(against)).rejects.toThrow();
  await nx([
    'generate',
    '@hao-nx-toolkit/asyncapi:contract',
    '--name=unrelated-new',
    '--no-interactive',
  ]);
  await expect(check()).rejects.toThrow('contract-removed');
  await expect(
    nx([
      'run',
      'unrelated-new:breaking',
      against,
      '--onMissingBaseline=skip-new',
      '--output-style=static',
    ]),
  ).rejects.toThrow('contract-removed');
  config.name = 'renamed-events';
  config.metadata.asyncapi = { entry: 'relocated.yaml' };
  await writeFile(projectFile, JSON.stringify(config));
  await expect(check()).rejects.toThrow('contract-removed');
  const nxPath = join(workspace, 'nx.json');
  const nxConfig = JSON.parse(await readFile(nxPath, 'utf8'));
  nxConfig.plugins[0].options = {
    ...nxConfig.plugins[0].options,
    breaking: { against: base, renames: { [project]: config.name } },
  };
  await writeFile(nxPath, JSON.stringify(nxConfig));
  expect((await check()).stdout).toContain('asyncapi-governance: pass');
  const fresh = await nx([
    'run',
    'unrelated-new:breaking',
    '--onMissingBaseline=skip-new',
    '--output-style=static',
  ]);
  expect(fresh.stdout).toContain('unrelated-new: skipped-new (' + base + ')');
  await writeFile(join(workspace, payload), JSON.stringify(changedPayload));
  await expect(check()).rejects.toThrow('/payload/properties/status/type');
  await rm(join(workspace, historicalRoot), { recursive: true, force: true });
  delete nxConfig.plugins[0].options.breaking;
  await writeFile(nxPath, JSON.stringify(nxConfig));
  await expect(check()).rejects.toThrow('contract-removed');
  await writeFile(join(workspace, payload), originalPayload);
  await mkdir(join(workspace, historicalRoot), { recursive: true });
  await writeFile(projectFile, JSON.stringify({ ...config, name: project }));
  const oldSource = (await git(['show', base + ':' + oldEntry])).stdout;
  await writeFile(join(workspace, newEntry), oldSource);
  expect((await git(['rev-parse', 'HEAD'])).stdout).toBe(base);
  expect((await git(['ls-files', '--stage'])).stdout).toBe(index);
  await writeFile(join(workspace, payload), JSON.stringify(changedPayload));
  await git(['add', payload]);
  await commit('Different historical payload');
  const updated = (await git(['rev-parse', 'HEAD'])).stdout;
  await git(['update-ref', 'refs/heads/compatibility-base', updated]);
  await writeFile(join(workspace, payload), originalPayload);
  await expect(compare('--against=compatibility-base')).rejects.toThrow(
    '/payload/properties/status/type',
  );

  const shallow = await mkdtemp(join(tmpdir(), 'asyncapi-shallow-'));
  const checkoutGit = join(workspace, '.git');
  const saved = join(shallow, 'full-history');
  try {
    await git([
      'clone',
      '--depth=1',
      '--no-checkout',
      pathToFileURL(workspace).href,
      join(shallow, 'checkout'),
    ]);
    await rename(checkoutGit, saved);
    try {
      await rename(join(shallow, 'checkout/.git'), checkoutGit);
      try {
        await expect(compare(against)).rejects.toThrow('shallow clone');
      } finally {
        await rename(checkoutGit, join(shallow, 'checkout/.git'));
      }
    } finally {
      await rename(saved, checkoutGit);
    }
  } finally {
    await rm(shallow, { recursive: true, force: true });
  }

  const parent = 'shared/policy-parent.yaml';
  const grandparent = 'shared/policy-grandparent.yaml';
  config.metadata.asyncapi.ruleset = '.spectral.yaml';
  await writeFile(projectFile, JSON.stringify({ ...config, name: project }));
  await writeFile(
    join(workspace, historicalRoot, '.spectral.yaml'),
    'extends: "../../../shared/policy-parent.yaml"\n',
  );
  await writeFile(
    join(workspace, parent),
    'extends: "./policy-grandparent.yaml"\n',
  );
  const rule = (severity: 'error' | 'off') =>
    JSON.stringify({
      rules: {
        'policy-title': {
          severity,
          given: '$.info.title',
          then: { function: 'truthy' },
        },
      },
    });
  await git(['add', '-A', historicalRoot, parent, payload]);
  await commit('Ruleset with a missing historical extension');
  const missingParent = (await git(['rev-parse', 'HEAD'])).stdout;
  await writeFile(join(workspace, grandparent), rule('error'));
  await git(['add', grandparent]);
  await commit('Complete lint policy');
  const lintBaseline = (await git(['rev-parse', 'HEAD'])).stdout;
  const lintPolicyTasks = (ref: string) => [
    () => compare('--against=' + ref),
    () =>
      nx([
        'run',
        'asyncapi-governance:check-deletions',
        '--against=' + ref,
        '--output-style=static',
      ]),
  ];
  for (const run of lintPolicyTasks(lintBaseline)) {
    expect((await run()).stdout).toContain('pass');
  }
  await writeFile(join(workspace, grandparent), rule('off'));
  for (const run of lintPolicyTasks(lintBaseline)) {
    await expect(run()).rejects.toThrow('lint-policy-changed');
  }
  for (const run of lintPolicyTasks(missingParent)) {
    await expect(run()).rejects.toThrow(
      /Missing Spectral ruleset.*policy-grandparent/,
    );
  }
}

it(
  'reports malformed AsyncAPI graph inputs and clears the workspace check after repair',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx }) => {
      const write = (file: string, value: string | object) =>
        writeFile(
          join(workspace, file),
          typeof value === 'string' ? value : JSON.stringify(value),
        );
      const nxJson = JSON.parse(
        await readFile(join(workspace, 'nx.json'), 'utf8'),
      );
      const configure = (report: boolean) =>
        write('nx.json', {
          ...nxJson,
          plugins: [
            ...nxJson.plugins.filter(
              (entry: string | { plugin: string }) =>
                (typeof entry === 'string' ? entry : entry.plugin) !==
                pluginName,
            ),
            report
              ? { plugin: pluginName, options: { onGraphError: 'report' } }
              : pluginName,
          ],
        });
      for (const project of ['events', 'models', 'healthy'])
        await mkdir(join(workspace, project));
      for (const project of ['events', 'healthy']) {
        await write(project + '/project.json', {
          name: project,
          metadata: { asyncapi: { entry: 'api.yaml' } },
        });
      }
      const validEntry =
        'asyncapi: 3.0.0\ninfo: { title: Events, version: 1.0.0 }\nchannels: {}';
      await write('healthy/api.yaml', validEntry);
      await write('events/api.yaml', 'asyncapi: 3.0.0\nchannels: *missing');
      await write('fixture/project.json', {
        name: 'fixture',
        targets: {
          check: { executor: pluginName + ':check-graph', cache: false },
        },
      });
      await write('models/project.json', { name: 'models' });
      const manifest = {
        mode: 'models',
        contract: 'events',
        language: 'go',
        package: 'models',
        outputDirectory: 'generated',
        generatedMode: 'ephemeral',
      };
      const writeManifest = (outputDirectory: string | number) =>
        write('models/asyncapi.codegen.json', { ...manifest, outputDirectory });
      await writeManifest(123);

      const list = () => nx(['show', 'projects', '--json']);
      const show = async (project: string) =>
        JSON.parse((await nx(['show', 'project', project, '--json'])).stdout);
      const check = () => nx(['run', 'fixture:check', '--output-style=static']);
      await configure(false);
      await expect(list()).rejects.toThrow(/outputDirectory/);
      await writeManifest('generated');
      const defaultEvents = await show('events');
      expect(defaultEvents.targets.bundle.cache).toBe(false);
      expect(defaultEvents.metadata?.contractDiagnostics).toBeUndefined();
      await writeManifest(123);

      await configure(true);
      expect(JSON.parse((await list()).stdout)).toEqual(
        expect.arrayContaining(['events', 'models', 'healthy']),
      );
      expect((await show('healthy')).targets.bundle.executor).toBe(
        pluginName + ':bundle',
      );
      const events = await show('events');
      expect(events.metadata.contractDiagnostics.asyncapi).toEqual([
        {
          plugin: pluginName,
          project: 'events',
          file: 'events/api.yaml',
          code: 'ASYNCAPI_GRAPH_INPUT',
          message: expect.stringContaining('Unresolved alias'),
        },
      ]);
      expect(
        (await show('models')).metadata.contractDiagnostics.asyncapi,
      ).toContainEqual({
        plugin: pluginName,
        project: 'models',
        file: 'models/asyncapi.codegen.json',
        code: 'ASYNCAPI_GRAPH_MANIFEST',
        message: expect.stringContaining('outputDirectory'),
      });
      const failedCheck = check();
      await expect(failedCheck).rejects.toMatchObject({
        exitCode: 1,
        stdout: expect.stringContaining(
          '[' +
            pluginName +
            ' ASYNCAPI_GRAPH_INPUT] events/api.yaml (events): ',
        ),
      });
      await expect(failedCheck).rejects.toMatchObject({
        stdout: expect.stringContaining(
          '[' +
            pluginName +
            ' ASYNCAPI_GRAPH_MANIFEST] models/asyncapi.codegen.json (models): ',
        ),
      });

      await write('events/api.yaml', validEntry);
      await writeManifest('generated');
      await expect(check()).resolves.toMatchObject({ exitCode: 0 });
      for (const project of ['events', 'models'])
        expect(
          (await show(project)).metadata?.contractDiagnostics,
        ).toBeUndefined();
    }),
  180_000,
);

it(
  'keeps known Spectral dependencies and reports every broken parent until repair',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx }) => {
      const write = (file: string, value: string | object) =>
        writeFile(
          join(workspace, file),
          typeof value === 'string' ? value : JSON.stringify(value),
        );
      const config = JSON.parse(
        await readFile(join(workspace, 'nx.json'), 'utf8'),
      );
      await write('nx.json', {
        ...config,
        plugins: [{ plugin: pluginName, options: { onGraphError: 'report' } }],
      });
      for (const root of ['events', 'shared'])
        await mkdir(join(workspace, root));
      await write('events/project.json', {
        name: 'events',
        metadata: {
          asyncapi: { entry: 'api.yaml', ruleset: '.spectral.yaml' },
        },
      });
      await write(
        'events/api.yaml',
        'asyncapi: 3.0.0\ninfo: { title: Events, version: 1.0.0 }\nchannels: {}',
      );
      await write('shared/project.json', {
        name: 'shared',
        targets: { verify: { command: 'echo healthy' } },
      });
      await write('shared/policy.yaml', 'rules: {}');
      await write('fixture/project.json', {
        name: 'fixture',
        targets: {
          check: { executor: pluginName + ':check-graph', cache: false },
        },
      });
      const good = '../shared/policy.yaml';
      const absent = ['./absent-one.yaml', './absent-two.yaml'];
      const ruleset = 'events/.spectral.yaml';
      const graph = async () =>
        JSON.parse((await nx(['graph', '--print'])).stdout).graph;
      const check = () => nx(['run', 'fixture:check', '--output-style=static']);

      for (const parents of [
        [absent[0], good, absent[1]],
        [good, ...absent],
      ]) {
        await write(ruleset, { extends: parents });
        const broken = await graph();
        expect(broken.dependencies.events).toContainEqual({
          source: 'events',
          target: 'shared',
          type: 'implicit',
        });
        expect(broken.nodes.events.data.targets.lint.cache).toBe(false);
        const diagnostics =
          broken.nodes.events.data.metadata.contractDiagnostics.asyncapi;
        expect(diagnostics).toEqual(
          ['events/absent-one.yaml', 'events/absent-two.yaml'].map((file) => ({
            plugin: pluginName,
            project: 'events',
            file: ruleset,
            code: 'ASYNCAPI_GRAPH_INPUT',
            message: `Missing Spectral ruleset "${file}".`,
          })),
        );
        const failed = check();
        for (const { message } of diagnostics) {
          await expect(failed).rejects.toMatchObject({
            exitCode: 1,
            stdout: expect.stringContaining(
              `[${pluginName} ASYNCAPI_GRAPH_INPUT] ${ruleset} (events): ${message}`,
            ),
          });
        }
      }
      const { stdout } = await nx([
        'show',
        'projects',
        '--affected',
        '--json',
        '--files=shared/policy.yaml',
      ]);
      expect(JSON.parse(stdout)).toEqual(
        expect.arrayContaining(['events', 'shared']),
      );
      await expect(nx(['run', 'shared:verify'])).resolves.toMatchObject({
        exitCode: 0,
      });

      await write('events/malformed.yaml', 'rules: [');
      await write(ruleset, {
        extends: [null, good, {}, './malformed.yaml'],
      });
      const malformed = await graph();
      expect(malformed.dependencies.events).toContainEqual({
        source: 'events',
        target: 'shared',
        type: 'implicit',
      });
      expect(malformed.nodes.events.data.targets.lint.cache).toBe(false);
      expect(
        malformed.nodes.events.data.metadata.contractDiagnostics.asyncapi,
      ).toEqual(
        [
          'Invalid Spectral extends entry 1 in "events/.spectral.yaml". Use a ruleset path or preset name.',
          'Invalid Spectral extends entry 3 in "events/.spectral.yaml". Use a ruleset path or preset name.',
          expect.stringContaining('events/malformed.yaml:'),
        ].map((message) => ({
          plugin: pluginName,
          project: 'events',
          file: ruleset,
          code: 'ASYNCAPI_GRAPH_INPUT',
          message,
        })),
      );
      await expect(check()).rejects.toMatchObject({ exitCode: 1 });
      for (const options of [undefined, { onGraphError: 'throw' }]) {
        await write('nx.json', {
          ...config,
          plugins: [{ plugin: pluginName, options }],
        });
        const defaultGraph = await graph();
        expect(defaultGraph.nodes.events.data.targets.lint.cache).toBe(false);
        expect(
          defaultGraph.nodes.events.data.metadata.contractDiagnostics,
        ).toBeUndefined();
      }
      await write('nx.json', {
        ...config,
        plugins: [{ plugin: pluginName, options: { onGraphError: 'report' } }],
      });
      await write(ruleset, { extends: [good, ...absent] });
      await expect(check()).rejects.toMatchObject({ exitCode: 1 });
      await write('events/absent-one.yaml', 'rules: {}');
      await write('events/absent-two.yaml', 'rules: {}');
      await expect(check()).resolves.toMatchObject({ exitCode: 0 });
      const repaired = await graph();
      expect(
        repaired.nodes.events.data.metadata.contractDiagnostics,
      ).toBeUndefined();
      expect(repaired.nodes.events.data.targets.lint.cache).toBe(true);
    }),
  180_000,
);

it(
  'runs Spectral lint uncached for rulesets whose dependencies cannot be enumerated',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx }) => {
      const write = (file: string, value: string | object) =>
        writeFile(
          join(workspace, file),
          typeof value === 'string' ? value : JSON.stringify(value),
        );
      const config = JSON.parse(
        await readFile(join(workspace, 'nx.json'), 'utf8'),
      );
      await write('nx.json', {
        ...config,
        plugins: [{ plugin: pluginName, options: { onGraphError: 'report' } }],
      });
      await mkdir(join(workspace, 'events', 'functions'), { recursive: true });
      await write('fixture/project.json', {
        name: 'fixture',
        targets: {
          check: { executor: pluginName + ':check-graph', cache: false },
        },
      });
      await write(
        'events/api.yaml',
        [
          'asyncapi: 3.0.0',
          'info:',
          '  title: Events',
          '  version: 1.0.0',
          '  description: Local fixture events',
          '  contact: { name: Event Support }',
          'channels: {}',
        ].join('\n'),
      );

      await write('events/preset.yaml', { extends: ['spectral:asyncapi'] });
      await write(
        'events/functions/isEvents.js',
        'export default (title) => title === "Events" ? [] : [{ message: "Unexpected title" }];',
      );
      await write('events/custom.yaml', {
        functions: ['isEvents'],
        rules: {
          'events-title': {
            given: '$.info.title',
            then: { function: 'isEvents' },
          },
        },
      });
      for (const extension of ['js', 'cjs']) {
        await write(
          'events/module.' + extension,
          'module.exports = { rules: { title: { given: "$.info.title", then: { function: (value) => value ? [] : [{ message: "Missing title" }] } } } };',
        );
      }

      for (const ruleset of [
        'preset.yaml',
        'custom.yaml',
        'module.js',
        'module.cjs',
      ]) {
        await write('events/project.json', {
          name: 'events',
          metadata: { asyncapi: { entry: 'api.yaml', ruleset } },
        });
        const { stdout } = await nx(['show', 'project', 'events', '--json']);
        const project = JSON.parse(stdout);
        expect(project.metadata.contractDiagnostics, ruleset).toBeUndefined();
        expect(project.targets.lint.cache, ruleset).toBe(false);
        expect(project.targets.bundle.cache, ruleset).toBe(true);
        await expect(
          nx(['run', 'fixture:check', '--output-style=static']),
          ruleset,
        ).resolves.toMatchObject({ exitCode: 0 });
        await expect(
          nx(['run', 'events:lint', '--output-style=static']),
          ruleset,
        ).resolves.toMatchObject({ exitCode: 0 });
      }
    }),
  180_000,
);

it.each(['together', 'peer first', 'events first'])(
  'blocks cached and uncached peer bundles that overlap another contract input (%s)',
  (order) =>
    withInstalledWorkspace('tarball', async ({ workspace, nx }) => {
      const write = (file: string, value: string | object) =>
        writeFile(
          join(workspace, file),
          typeof value === 'string' ? value : JSON.stringify(value),
        );
      const config = JSON.parse(
        await readFile(join(workspace, 'nx.json'), 'utf8'),
      );
      const report = {
        plugin: pluginName,
        options: { onGraphError: 'report' },
      };
      const scoped = (root: string) => ({
        plugin: pluginName,
        include: [root + '/**'],
        ...(order === 'peer first' && root === 'events'
          ? {}
          : { options: report.options }),
      });
      const registrations =
        order === 'together'
          ? [report]
          : (order === 'peer first'
              ? ['peer', 'events']
              : ['events', 'peer']
            ).map(scoped);
      await write('nx.json', { ...config, plugins: registrations });
      await write('fixture/project.json', {
        name: 'fixture',
        targets: {
          check: { executor: pluginName + ':check-graph', cache: false },
        },
      });
      for (const root of ['events', 'peer']) await mkdir(join(workspace, root));
      const contract = (name: string) => ({
        name,
        metadata: { asyncapi: { entry: 'api.yaml' } },
      });
      const entry = [
        'asyncapi: 3.0.0',
        'info:',
        '  title: Events',
        '  version: 1.0.0',
        '  description: Local fixture events',
        '  contact: { name: Event Support }',
        'channels: {}',
      ].join('\n');
      await write('peer/project.json', contract('peer'));
      await write('peer/api.yaml', entry);
      const bundle = ['run', 'peer:bundle', '--output-style=static'];
      const check = () => nx(['run', 'fixture:check', '--output-style=static']);
      await nx(bundle);
      expect((await nx(bundle)).stdout).toMatch(
        /peer:bundle +\[(?:local cache|existing outputs match the cache)/,
      );
      const output = 'dist/contracts/asyncapi/peer/asyncapi.yaml';
      const original = await readFile(join(workspace, output), 'utf8');

      await write('events/project.json', {
        ...contract('events'),
        ...(order === 'together' && {
          targets: { lint: { command: 'echo authored' } },
        }),
      });
      await write(
        'events/api.yaml',
        [
          entry,
          'components:',
          ...(order === 'together'
            ? ['  missing: { $ref: ./missing.yaml }']
            : []),
          '  peer: { $ref: ../' + output + ' }',
        ].join('\n'),
      );
      const failure = check();
      if (order === 'together') {
        await expect(failure).rejects.toMatchObject({
          stdout: expect.stringContaining(
            'Missing AsyncAPI document "events/missing.yaml".',
          ),
        });
      }
      await expect(failure).rejects.toMatchObject({
        exitCode: 1,
        stdout: expect.stringContaining(
          'peer:bundle bundle output "' + output + '" overlaps',
        ),
      });
      for (const args of [bundle, [...bundle, '--skip-nx-cache']]) {
        await write(output, 'preserve existing output');
        const failure = await nx(args).catch(
          (error: { exitCode: number; stdout: string; stderr: string }) =>
            error,
        );
        expect(failure.exitCode).toBe(1);
        expect(failure.stdout + failure.stderr).toContain(
          'peer:bundle bundle output "' + output + '" overlaps',
        );
        expect(await readFile(join(workspace, output), 'utf8')).toBe(
          'preserve existing output',
        );
      }

      if (order === 'peer first') {
        await write('nx.json', {
          ...config,
          plugins: [{ ...report, exclude: ['events/**'] }],
        });
        await expect(check()).resolves.toMatchObject({ exitCode: 0 });
        await expect(nx(bundle)).resolves.toMatchObject({ exitCode: 0 });
        expect(await readFile(join(workspace, output), 'utf8')).toBe(original);
        await write('nx.json', { ...config, plugins: registrations });
      }

      await write('events/project.json', contract('events'));
      await write('events/api.yaml', entry);
      await expect(check()).resolves.toMatchObject({ exitCode: 0 });
      await expect(nx(bundle)).resolves.toMatchObject({ exitCode: 0 });
      expect(await readFile(join(workspace, output), 'utf8')).toBe(original);
    }),
  180_000,
);

it(
  'protects a participating contract ruleset from another registration’s codegen output',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx }) => {
      const write = (file: string, value: string | object) =>
        writeFile(
          join(workspace, file),
          typeof value === 'string' ? value : JSON.stringify(value),
        );
      const config = JSON.parse(
        await readFile(join(workspace, 'nx.json'), 'utf8'),
      );
      const registration = (include: string[]) => ({
        plugin: pluginName,
        options: { onGraphError: 'report' },
        include,
      });
      await write('nx.json', {
        ...config,
        plugins: [
          registration(['base/**', 'models/**']),
          registration(['events/**']),
        ],
      });
      await write('fixture/project.json', {
        name: 'fixture',
        targets: {
          check: { executor: pluginName + ':check-graph', cache: false },
        },
      });
      for (const directory of ['base', 'events', 'models', 'template'])
        await mkdir(join(workspace, directory));
      for (const name of ['base', 'events']) {
        await write(name + '/project.json', {
          name,
          metadata: { asyncapi: { entry: 'api.yaml' } },
        });
        await write(
          name + '/api.yaml',
          'asyncapi: 3.0.0\ninfo: { title: Events, version: 1.0.0, description: Local events, contact: { name: Event Support } }\nchannels: {}\n',
        );
      }
      await write('models/project.json', { name: 'models' });
      await write('models/asyncapi.codegen.json', {
        contract: 'base',
        mode: 'template',
        template: 'template',
        outputDirectory: 'generated',
      });
      await write('template/parameters.schema.json', {
        type: 'object',
        properties: {},
        additionalProperties: false,
      });
      await write(
        'template/template.cjs',
        'module.exports = () => ({ "rules.go": "export default { rules: {} };" });',
      );
      const codegen = ['run', 'models:codegen', '--output-style=static'];
      const check = () => nx(['run', 'fixture:check', '--output-style=static']);
      const output = 'models/generated/rules.go';
      await nx(codegen);
      expect((await nx(codegen)).stdout).toMatch(
        /models:codegen +\[(?:local cache|existing outputs match the cache)/,
      );
      const original = await readFile(join(workspace, output), 'utf8');
      await write('events/project.json', {
        name: 'events',
        metadata: { asyncapi: { entry: 'api.yaml', ruleset: 'rules.yaml' } },
      });
      await write('events/rules.yaml', {
        extends: ['../' + output],
        rules: {},
      });
      const conflict =
        'models:codegen generated output "models/generated" overlaps "' +
        output +
        '"';
      const sentinel = original + '\n// preserve existing output\n';
      for (const args of [codegen, [...codegen, '--skip-nx-cache']]) {
        await write(output, sentinel);
        const outcome = await nx(args).catch(
          (error: { exitCode: number; stdout: string; stderr: string }) =>
            error,
        );
        expect(outcome.exitCode).toBe(1);
        expect(outcome.stdout + outcome.stderr).toContain(conflict);
        expect(await readFile(join(workspace, output), 'utf8')).toBe(sentinel);
      }
      await expect(check()).rejects.toMatchObject({
        exitCode: 1,
        stdout: expect.stringContaining(conflict),
      });
      await write('events/rules.yaml', { rules: {} });
      await expect(check()).resolves.toMatchObject({ exitCode: 0 });
      await expect(nx(codegen)).resolves.toMatchObject({ exitCode: 0 });
      expect(await readFile(join(workspace, output), 'utf8')).toBe(original);
    }),
  180_000,
);

it.each(['peer first', 'scoped peer first'])(
  'blocks both bundle writers when scoped registrations resolve to the same output (%s)',
  (order) =>
    withInstalledWorkspace('tarball', async ({ workspace, nx }) => {
      const write = (file: string, value: string | object) =>
        writeFile(
          join(workspace, file),
          typeof value === 'string' ? value : JSON.stringify(value),
        );
      const config = JSON.parse(
        await readFile(join(workspace, 'nx.json'), 'utf8'),
      );
      const peer = {
        plugin: pluginName,
        options: {
          onGraphError: 'report',
          bundleDirectory: 'dist/contracts/asyncapi/@org',
          bundleTargetName: 'archive',
        },
        include: ['peer/**', 'events/**'],
        exclude: ['events/**'],
      };
      const scoped = {
        plugin: pluginName,
        options: { onGraphError: 'report' },
        include: ['events/**'],
      };
      const registrations =
        order === 'peer first' ? [peer, scoped] : [scoped, peer];
      const output = 'dist/contracts/asyncapi/@org/peer/asyncapi.yaml';
      const check = () => nx(['run', 'fixture:check', '--output-style=static']);
      await write('fixture/project.json', {
        name: 'fixture',
        targets: {
          check: { executor: pluginName + ':check-graph', cache: false },
          healthy: { command: 'node --version' },
        },
      });
      for (const [name, root] of [
        ['peer', 'peer'],
        ['@org/peer', 'events'],
      ]) {
        await mkdir(join(workspace, root));
        await write(root + '/project.json', {
          name,
          metadata: { asyncapi: { entry: 'api.yaml' } },
        });
        await write(
          root + '/api.yaml',
          'asyncapi: 3.0.0\ninfo: { title: ' +
            root +
            ', version: 1.0.0 }\nchannels: {}\n',
        );
      }
      const writers = [
        { registration: peer, task: 'peer:archive' },
        { registration: scoped, task: '@org/peer:bundle' },
      ];
      for (const { registration, task } of writers) {
        await write('nx.json', { ...config, plugins: [registration] });
        const bundle = ['run', task, '--output-style=static'];
        await nx(bundle);
        expect((await nx(bundle)).stdout).toMatch(
          /\[(?:local cache|existing outputs match the cache)/,
        );
      }

      await write('nx.json', { ...config, plugins: registrations });
      const messages = writers.map(
        ({ task }) => task + ' bundle output "' + output + '" overlaps',
      );
      const report = check();
      for (const message of messages) {
        await expect(report).rejects.toMatchObject({
          exitCode: 1,
          stdout: expect.stringContaining(message),
        });
      }
      for (const [{ task }, message] of writers.map(
        (writer, index) => [writer, messages[index]] as const,
      )) {
        for (const flags of [[], ['--skip-nx-cache']]) {
          await write(output, 'preserve existing output');
          const failure = await nx([
            'run',
            task,
            '--output-style=static',
            ...flags,
          ]).catch(
            (error: { exitCode: number; stdout: string; stderr: string }) =>
              error,
          );
          expect(failure.exitCode).toBe(1);
          expect(failure.stdout + failure.stderr).toContain(message);
          expect(await readFile(join(workspace, output), 'utf8')).toBe(
            'preserve existing output',
          );
        }
      }
      await expect(
        nx(['run', 'fixture:healthy', '--output-style=static']),
      ).resolves.toMatchObject({ exitCode: 0 });

      const updateScopedDirectory = (bundleDirectory: string) =>
        write('nx.json', {
          ...config,
          plugins: registrations.map((registration) =>
            registration === scoped
              ? { ...scoped, options: { ...scoped.options, bundleDirectory } }
              : registration,
          ),
        });

      // A nested claim still conflicts when its initial path check fails
      // because the other writer already has a file at the parent path.
      await updateScopedDirectory(output);
      const nestedReport = check();
      for (const message of [
        messages[0],
        '@org/peer:bundle bundle output "' +
          output +
          '/@org/peer/asyncapi.yaml" overlaps',
      ]) {
        await expect(nestedReport).rejects.toMatchObject({
          exitCode: 1,
          stdout: expect.stringContaining(message),
        });
      }

      await updateScopedDirectory('dist/events');
      await expect(check()).resolves.toMatchObject({ exitCode: 0 });
      for (const { task } of writers)
        await expect(
          nx(['run', task, '--output-style=static']),
        ).resolves.toMatchObject({ exitCode: 0 });
    }),
  180_000,
);

it(
  'can warn on unverifiable lint policy in both Git compatibility checks',
  () =>
    withInstalledWorkspace('tarball', async ({ workspace, nx, run }) => {
      const project = 'lint-policy-events';
      const directory = 'contracts/asyncapi/' + project;
      await nx(governanceArgs);
      await nx([
        'generate',
        pluginName + ':contract',
        '--name=' + project,
        '--no-interactive',
      ]);
      const projectPath = join(workspace, directory, 'project.json');
      const metadata = JSON.parse(await readFile(projectPath, 'utf8'));
      metadata.metadata.asyncapi.ruleset = 'spectral.yaml';
      await writeFile(projectPath, JSON.stringify(metadata));
      await writeFile(
        join(workspace, directory, metadata.metadata.asyncapi.entry),
        [
          'asyncapi: 3.0.0',
          'info:',
          '  title: Events',
          '  version: 1.0.0',
          '  description: Local fixture events',
          '  contact: { name: Event Support }',
          'channels: {}',
        ].join('\n'),
      );
      const ruleset = directory + '/spectral.yaml';
      const extension = directory + '/local-policy.yaml';
      const localRules = (severity: 'error' | 'off') =>
        JSON.stringify({
          rules: {
            'contract-title': {
              severity,
              given: '$.info.title',
              then: { function: 'truthy' },
            },
          },
        });
      await writeFile(
        join(workspace, ruleset),
        'extends: ["spectral:asyncapi", "./local-policy.yaml"]\n',
      );

      const nxPath = join(workspace, 'nx.json');
      const config = JSON.parse(await readFile(nxPath, 'utf8'));
      const writeConfig = (
        lintPolicyUnverifiable?: 'fail' | 'warn',
        exclude?: string[],
      ) =>
        writeFile(
          nxPath,
          JSON.stringify({
            ...config,
            plugins: config.plugins.map(
              (entry: string | { plugin: string; options?: object }) => {
                if (
                  (typeof entry === 'string' ? entry : entry.plugin) !==
                  pluginName
                ) {
                  return entry;
                }
                return {
                  ...(typeof entry === 'string' ? { plugin: entry } : entry),
                  exclude,
                  options: {
                    ...(typeof entry === 'object' ? entry.options : {}),
                    breaking: {
                      policy: { mode: 'warn', unclassified: 'warn' },
                      governance: lintPolicyUnverifiable
                        ? { lintPolicyUnverifiable }
                        : undefined,
                    },
                  },
                };
              },
            ),
          }),
        );

      const git = (args: string[]) => run('git', args);
      const commit = async (message: string) => {
        await git([
          '-c',
          'user.name=Contract Fixture',
          '-c',
          'user.email=fixture@example.test',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-qm',
          message,
        ]);
        return (await git(['rev-parse', 'HEAD'])).stdout;
      };
      await writeConfig();
      await git(['init', '-q']);
      await git(['add', 'nx.json', directory]);
      const missing = await commit('Ruleset with a missing local extension');
      await writeFile(join(workspace, extension), 'rules: [\n');
      await git(['add', extension]);
      const malformed = await commit(
        'Ruleset with a malformed local extension',
      );
      await writeFile(join(workspace, extension), localRules('error'));
      await git(['add', extension]);
      const baseline = await commit('Ruleset with a valid local extension');

      async function checkBoth(
        against: string,
        success: boolean,
        expected: object,
      ) {
        for (const [name, target] of [
          [project, 'breaking'],
          ['asyncapi-governance', 'check-deletions'],
        ]) {
          const output = join(workspace, 'reports/asyncapi', name + '.json');
          await rm(output, { force: true });
          const task = nx([
            'run',
            name + ':' + target,
            '--against=' + against,
            '--format=json',
            '--reportFile=reports/{protocol}/{projectName}.json',
            '--output-style=static',
          ]);
          const result = await task.catch((error) => {
            if (typeof error.exitCode !== 'number') throw error;
            return error;
          });
          expect(result.exitCode === 0, result.stdout + result.stderr).toBe(
            success,
          );
          const report = await readFile(output, 'utf8').catch((cause) => {
            throw new Error(
              `${name}:${target} did not write its JSON report.\n${result.stdout}\n${result.stderr}`,
              { cause },
            );
          });
          expect(JSON.parse(report), target).toMatchObject({
            success,
            ...expected,
          });
        }
      }

      const unverifiable = {
        ruleId: 'lint-policy-unverifiable',
        classification: 'review-required',
        severity: 'review-required',
        location: '/projects/' + project + '/ruleset',
        message: expect.stringContaining('cannot be compared'),
      };
      for (const action of [undefined, 'fail'] as const) {
        await writeConfig(action);
        await checkBoth(baseline, false, {
          status: 'review-required',
          decision: 'fail',
          findings: [{ ...unverifiable, action: 'fail' }],
        });
      }

      await writeConfig('warn');
      await checkBoth(baseline, true, {
        status: 'review-required',
        decision: 'warn',
        findings: [{ ...unverifiable, action: 'warn' }],
      });

      await writeFile(join(workspace, extension), localRules('off'));
      await checkBoth(baseline, false, {
        decision: 'fail',
        findings: [{ ruleId: 'lint-policy-changed', action: 'fail' }],
      });
      await writeFile(join(workspace, extension), localRules('error'));

      await writeConfig('warn', ['unrelated/**']);
      await checkBoth(baseline, false, {
        decision: 'fail',
        findings: [
          { ruleId: 'inventory-scope-changed', action: 'fail' },
          { ...unverifiable, action: 'warn' },
        ],
      });
      await writeConfig('warn');

      for (const invalid of [missing, malformed]) {
        await checkBoth(invalid, false, {
          status: 'error',
          decision: 'fail',
          findings: [
            {
              ruleId: 'comparison-error',
              action: 'fail',
              message: expect.stringContaining(extension),
            },
          ],
        });
      }
    }),
  180_000,
);
