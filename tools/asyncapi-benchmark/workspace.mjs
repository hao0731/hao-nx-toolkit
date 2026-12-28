import { execFile } from 'node:child_process';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { npmInvocation } from './npm.mjs';
import { observations, modes } from './observations.mjs';

export const plugin = '@hao-nx-toolkit/asyncapi';
export const defaultNx = '24.0.0';

const execute = promisify(execFile);
const toolNames = [
  '@asyncapi/parser',
  '@asyncapi/bundler',
  '@asyncapi/diff',
  '@stoplight/spectral-cli',
];
const loadJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const saveJson = async (path, value) =>
  writeFile(path, JSON.stringify(value, null, 2) + '\n');

export async function withInstalledWorkspace({ reference, nxVersion }, action) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'asyncapi-benchmark-')),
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
    FORCE_COLOR: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  });
  const run = (command, args) =>
    execute(command, args, {
      cwd: root,
      env,
      maxBuffer: 32 * 1024 * 1024,
      timeout: 120_000,
      encoding: 'utf8',
    });

  const npm = (args) => run(...npmInvocation(args));
  try {
    let installation;
    if (reference.endsWith('.tgz')) {
      await cp(resolve(reference), join(root, 'asyncapi.tgz'));
      installation = 'file:./asyncapi.tgz';
    } else if (
      /^@hao-nx-toolkit\/asyncapi@\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(reference)
    ) {
      installation = reference.slice(plugin.length + 1);
    } else
      throw new Error(
        'Provide an AsyncAPI package tarball or a pinned published package version.',
      );
    const manifestPath = join(root, 'package.json');
    await saveJson(manifestPath, {
      name: 'asyncapi-benchmark',
      private: true,
      devDependencies: { nx: nxVersion, [plugin]: installation },
    });
    await saveJson(join(root, 'nx.json'), {
      analytics: false,
      neverConnectToCloud: true,
    });
    await mkdir(join(root, 'fixture'));
    await saveJson(join(root, 'fixture/project.json'), { name: 'fixture' });
    await npm(['install', '--no-audit', '--no-fund', '--prefer-offline']);
    const validator = join(root, 'independent-validator');
    await mkdir(validator);
    await saveJson(join(validator, 'package.json'), {
      name: 'independent-validator',
      private: true,
      dependencies: { ajv: '8.17.1', yaml: '2.9.0' },
    });
    await npm([
      'install',
      '--prefix',
      validator,
      '--no-audit',
      '--no-fund',
      '--prefer-offline',
    ]);
    const validatorRequire = createRequire(join(validator, 'package.json'));
    const local = createRequire(manifestPath);
    const nx = (args) =>
      run(process.execPath, [local.resolve('nx/bin/nx.js'), ...args]);
    await nx([
      'generate',
      plugin + ':init',
      '--governance',
      '--skipFormat',
      '--no-interactive',
    ]);
    const packagePath = local.resolve(plugin + '/package.json');
    const metadata = await loadJson(packagePath);
    const executors = await loadJson(
      join(dirname(packagePath), metadata.executors),
    );
    const schema = async (target) =>
      loadJson(join(dirname(packagePath), executors.executors[target].schema));
    const supported = await schema('breaking');
    const governance = await schema('check-deletions');
    const capabilities = {
      shadow: Boolean(
        supported.properties.shadow && governance.properties.shadow,
      ),
      payloadAnalyzer: Boolean(supported.properties.payloadAnalyzer),
      reportFile: Boolean(
        supported.properties.reportFile && governance.properties.reportFile,
      ),
    };
    const versions = {
      plugin: metadata.version,
      nx: local('nx/package.json').version,
      node: process.version,
      git: (await run('git', ['--version'])).stdout.trim(),
      npm: (await npm(['--version'])).stdout.trim(),
      tools: Object.fromEntries(
        await Promise.all(
          toolNames.map(async (name) => [
            name,
            (await loadJson(join(root, 'node_modules', name, 'package.json')))
              .version,
          ]),
        ),
      ),
      validator: validatorRequire('ajv/package.json').version,
    };
    return await action({
      root,
      run,
      nx,
      versions,
      capabilities,
      Ajv: validatorRequire('ajv'),
      parseYaml: validatorRequire('yaml').parse,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function comparePair(workspace, pair, selectedModes = modes) {
  const { root, run, nx, capabilities } = workspace;
  const project = 'compatibility-events';
  const renamed = 'renamed-compatibility-events';
  const directory = 'contracts/asyncapi/' + project;
  const entry = join(root, directory, 'asyncapi.json');
  const manifest = join(root, directory, 'project.json');
  const config = join(root, 'nx.json');
  const projectExists = await readFile(manifest).then(
    () => true,
    (error) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    },
  );
  if (!projectExists) {
    await nx([
      'generate',
      plugin + ':contract',
      '--name=' + project,
      '--format=json',
      '--no-interactive',
    ]);
    await run('git', ['init', '-q']);
  }
  const originalProject = await loadJson(manifest);
  const originalConfig = await loadJson(config);
  await saveJson(entry, pair.before);
  await run('git', [
    'add',
    'nx.json',
    directory,
    'asyncapi-governance/project.json',
  ]);
  await run('git', [
    '-c',
    'user.name=AsyncAPI benchmark',
    '-c',
    'user.email=benchmark@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-qm',
    'Enroll benchmark baseline',
    '--allow-empty',
  ]);
  const baseline = (await run('git', ['rev-parse', 'HEAD'])).stdout.trim();
  if (selectedModes.includes('artifact')) {
    await nx([
      'run',
      project + ':bundle',
      '--skipNxCache',
      '--output-style=static',
    ]);
    await cp(
      join(root, 'dist/contracts/asyncapi', project, 'asyncapi.yaml'),
      join(root, 'baseline.yaml'),
    );
  }
  await saveJson(entry, pair.after);
  const rows = [];
  const details = {};
  for (const mode of selectedModes) {
    let name = project;
    let target = 'breaking';
    const against =
      mode === 'artifact'
        ? '--baselineFile=baseline.yaml'
        : '--against=' + baseline;
    if (mode === 'rename') {
      name = 'asyncapi-governance';
      target = 'check-deletions';
      await saveJson(manifest, { ...originalProject, name: renamed });
      const mapped = structuredClone(originalConfig);
      const index = mapped.plugins.findIndex(
        (registration) => (registration.plugin ?? registration) === plugin,
      );
      const registration = mapped.plugins[index];
      mapped.plugins[index] = {
        plugin,
        options: {
          ...registration.options,
          breaking: {
            ...registration.options?.breaking,
            renames: { [project]: renamed },
          },
        },
      };
      await saveJson(config, mapped);
    }
    const destination = 'reports/{protocol}/{projectName}.json';
    const args = [
      'run',
      name + ':' + target,
      against,
      '--format=json',
      '--skipNxCache',
      '--output-style=static',
      '--policy.mode=enforce',
      '--policy.unclassified=error',
    ];
    if (capabilities.reportFile) args.push('--reportFile=' + destination);
    if (capabilities.shadow) args.push('--shadow=true');
    if (capabilities.reportFile)
      await rm(join(root, 'reports', 'asyncapi', name + '.json'), {
        force: true,
      });
    const result = await nx(args).catch((error) => {
      if (typeof error.code !== 'number') throw error;
      return { stdout: error.stdout, stderr: error.stderr, failed: true };
    });
    const report = capabilities.reportFile
      ? await loadJson(join(root, 'reports', 'asyncapi', name + '.json')).catch(
          (error) => {
            throw new Error(
              `Missing report for ${mode}: ${result.stderr}\n${result.stdout}`,
              { cause: error },
            );
          },
        )
      : parseReport(result.stdout);
    if (report.status === 'error')
      throw new Error(
        `Comparison error in ${mode}: ${JSON.stringify(report.findings)}`,
      );
    if (report.success === Boolean(result.failed))
      throw new Error(`Nx exit status does not match the report in ${mode}.`);
    const measured = observations(report, mode, pair.rows);
    rows.push(...measured.rows);
    details[mode] = measured.details;
    if (mode === 'rename') {
      await saveJson(manifest, originalProject);
      await saveJson(config, originalConfig);
    }
  }
  return { rows, details };
}

function parseReport(stdout) {
  // Older versions may place the JSON object between Nx's text headers.
  const start = stdout.indexOf('{\n  "protocol": "asyncapi"');
  const end = stdout.indexOf('\n}', start);
  if (start < 0 || end < 0)
    throw new Error('The installed plugin produced no supported JSON report.');
  return JSON.parse(stdout.slice(start, end + 2));
}
