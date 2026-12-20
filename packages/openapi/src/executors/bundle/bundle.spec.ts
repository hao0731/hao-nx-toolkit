import type {
  ExecutorContext,
  ProjectConfiguration,
  TargetConfiguration,
} from '@nx/devkit';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import bundle from './bundle';

const projectName = 'shipping-api';
const projectRoot = 'contracts/shipping service';
const entry = 'versions/v1 spec.yaml';
const redoclyConfig = 'rules/local rules.yaml';
const target = 'assemble';
const output = 'dist custom/shipping-api/openapi.yaml';
const bundled =
  'openapi: 3.0.3\ninfo: { title: Shipping API, version: 1.0.0 }\npaths: {}\n';

let context: ExecutorContext;
let bundleTarget: TargetConfiguration;
let workspace: string;
let project: string;

function write(file: string, content: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function installCli(script: string) {
  const cli = join(workspace, 'node_modules', '@redocly', 'cli');
  write(
    join(cli, 'package.json'),
    JSON.stringify({
      name: '@redocly/cli',
      version: '2.97.0',
      bin: { redocly: 'bin/cli.cjs' },
    }),
  );
  write(join(cli, 'bin', 'cli.cjs'), script);
}

describe('OpenAPI bundle executor', () => {
  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'openapi-bundle-'));
    project = join(workspace, projectRoot);
    write(join(project, entry), bundled);
    write(join(project, redoclyConfig), 'extends: [recommended]\n');
    bundleTarget = {
      executor: '@hao-nx-toolkit/openapi:bundle',
      outputs: [`{workspaceRoot}/${output}`],
    };
    const data: ProjectConfiguration = {
      root: projectRoot,
      metadata: { openapi: { entry, redoclyConfig } },
      targets: { [target]: bundleTarget },
    };
    context = {
      root: workspace,
      cwd: workspace,
      isVerbose: false,
      nxJsonConfiguration: {},
      projectName,
      targetName: target,
      projectsConfigurations: {
        version: 2,
        projects: { [projectName]: data },
      },
      projectGraph: {
        nodes: { [projectName]: { name: projectName, type: 'lib', data } },
        dependencies: {},
      },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(workspace, { recursive: true, force: true });
  });

  it('publishes a bundle to the output of the renamed target', async () => {
    installCli(`
      const fs = require('node:fs');
      const [command, entry, configFlag, config, outputFlag, output, ...flags] = process.argv.slice(2);
      if (fs.realpathSync(process.cwd()) !== fs.realpathSync(${JSON.stringify(project)}) ||
        command !== 'bundle' || configFlag !== '--config' || outputFlag !== '--output' ||
        fs.realpathSync(entry) !== fs.realpathSync(${JSON.stringify(join(project, entry))}) ||
        fs.realpathSync(config) !== fs.realpathSync(${JSON.stringify(join(project, redoclyConfig))}) ||
        flags.includes('--dereferenced')) process.exit(3);
      fs.writeFileSync(output, ${JSON.stringify(bundled)});
    `);
    await expect(bundle({}, context)).resolves.toEqual({ success: true });
    expect(parse(readFileSync(join(workspace, output), 'utf8'))).toEqual({
      openapi: '3.0.3',
      info: { title: 'Shipping API', version: '1.0.0' },
      paths: {},
    });
  });

  it('keeps the previous bundle and removes temporary files after a Redocly failure', async () => {
    const published = join(workspace, output);
    const previous = 'last successful bundle';
    write(published, previous);
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    installCli(`
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      fs.writeFileSync(args[args.indexOf('--output') + 1], ${JSON.stringify(bundled)});
      process.exitCode = 1;
    `);

    await expect(bundle({}, context)).resolves.toEqual({ success: false });
    expect(readFileSync(published, 'utf8')).toBe(previous);
    expect(readdirSync(dirname(published))).toEqual(['openapi.yaml']);
    expect(errors).toHaveBeenCalledWith(
      expect.stringMatching(/Redocly bundle.*exit code 1/),
    );
  });

  it('rejects a successful CLI result when the output is not an OpenAPI document', async () => {
    const published = join(workspace, output);
    write(published, bundled);
    installCli(`
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      fs.writeFileSync(args[args.indexOf('--output') + 1], 'status: ok\\n');
    `);

    await expect(bundle({}, context)).rejects.toThrow(/Redocly.*valid OpenAPI/);
    expect(readFileSync(published, 'utf8')).toBe(bundled);
    expect(readdirSync(dirname(published))).toEqual(['openapi.yaml']);
  });

  it('only requests a dereferenced bundle when configured', async () => {
    installCli(`
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      if (!args.includes('--dereferenced')) process.exit(3);
      fs.writeFileSync(args[args.indexOf('--output') + 1], ${JSON.stringify(bundled)});
    `);

    await expect(bundle({ dereferenced: true }, context)).resolves.toEqual({
      success: true,
    });
  });

  it('refuses to publish over the contract entry', async () => {
    bundleTarget.outputs = [`{projectRoot}/${entry}`];
    installCli(`
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      fs.writeFileSync(args[args.indexOf('--output') + 1], ${JSON.stringify(bundled.replace('Shipping API', 'Published API'))});
    `);

    await expect(bundle({}, context)).rejects.toThrow(
      /bundle output.*overlap.*entry/,
    );
    expect(readFileSync(join(project, entry), 'utf8')).toBe(bundled);
  });

  it('keeps a referenced schema intact when the bundle output overlaps it', async () => {
    const fragment = 'versions/quote-request.yaml';
    const bytes = 'type: string';
    write(
      join(project, entry),
      bundled +
        'components: {schemas: {PostalCode: {$ref: "./quote-request.yaml"}}}\n',
    );
    write(join(project, fragment), bytes);
    bundleTarget.outputs = ['{projectRoot}/' + fragment];
    installCli(
      'require("node:fs").writeFileSync(process.argv.at(-1), ' +
        JSON.stringify(bundled) +
        ');',
    );

    await expect(bundle({}, context)).rejects.toThrow(
      /bundle output.*overlaps.*quote-request.yaml/,
    );
    expect(readFileSync(join(project, fragment), 'utf8')).toBe(bytes);
  });

  it('rejects bundles whose declared outputs overlap across projects', async () => {
    const conflictingOutput = dirname(output);
    context.projectGraph.nodes['other-api'] = {
      name: 'other-api',
      type: 'lib',
      data: {
        root: 'contracts/other',
        metadata: { openapi: { entry: 'other.yaml' } },
        targets: {
          bundle: {
            executor: '@hao-nx-toolkit/openapi:bundle',
            outputs: [`{workspaceRoot}/${conflictingOutput}`],
          },
        },
      },
    };
    installCli(`
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      fs.writeFileSync(args[args.indexOf('--output') + 1], ${JSON.stringify(bundled)});
    `);

    await expect(bundle({}, context)).rejects.toThrow(
      /bundle output.*overlap.*other-api/,
    );
    expect(existsSync(join(workspace, conflictingOutput))).toBe(false);
  });

  it('rejects an entry symlink leading outside the contract project', async () => {
    const shared = join(workspace, 'shared');
    write(join(shared, 'v1 spec.yaml'), bundled);
    rmSync(join(project, 'versions'), { recursive: true });
    symlinkSync(shared, join(project, 'versions'), 'junction');
    installCli(`
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      fs.writeFileSync(args[args.indexOf('--output') + 1], ${JSON.stringify(bundled)});
    `);

    await expect(bundle({}, context)).rejects.toThrow(/entry.*outside/);
    expect(existsSync(join(workspace, output))).toBe(false);
  });

  it('rejects an output directory symlink leading outside the workspace', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'openapi-outside-'));
    try {
      symlinkSync(outside, join(workspace, 'dist custom'), 'junction');
      installCli(`
        const fs = require('node:fs');
        const args = process.argv.slice(2);
        fs.writeFileSync(args[args.indexOf('--output') + 1], ${JSON.stringify(bundled)});
      `);

      await expect(bundle({}, context)).rejects.toThrow(
        /bundle output.*outside/,
      );
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
