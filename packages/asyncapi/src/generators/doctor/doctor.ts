import {
  createProjectGraphAsync,
  logger,
  readNxJson,
  type Tree,
} from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { readContractDocuments, readWorkspaceFile } from '../../config/files';
import { collectRulesets } from '../../config/rulesets';
import { parseAsyncApiContractMetadata } from '../../config/metadata';
import {
  codegenManifest,
  parseGeneratedConfiguration,
  projectOutput,
} from '../../config/generated';
import { assertManagedOutput } from '../../executors/codegen/publish';
import {
  asyncapiPlugin,
  readAsyncApiPluginOptions,
  resolveAsyncApiContract,
} from '../../devkit';
import { resolveAsyncApiTool, type AsyncApiTool } from '../../tools/resolve';

export default async function doctorGenerator(tree: Tree): Promise<void> {
  async function probe(name: string, read: () => string | Promise<string>) {
    try {
      logger.info(`${name}: ${await read()}`);
    } catch (error) {
      logger.warn(
        `${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const tool = (name: AsyncApiTool) =>
    probe(name, () => resolveAsyncApiTool(tree.root, name).version);
  const command = (name: string, args: string[]) =>
    probe(name, () =>
      execFileSync(name, args, {
        cwd: tree.root,
        timeout: 10_000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim(),
    );

  await tool('@asyncapi/parser');
  await tool('@asyncapi/bundler');
  await tool('@asyncapi/diff');
  await tool('@stoplight/spectral-cli');
  await command('git', ['--version']);

  const config = readNxJson(tree) ?? {};
  const registered = config.plugins?.some(
    (entry) =>
      (typeof entry === 'string' ? entry : entry.plugin) === asyncapiPlugin,
  );
  if (registered) {
    await probe('AsyncAPI settings', () =>
      JSON.stringify(readAsyncApiPluginOptions(config)),
    );
  } else {
    logger.warn(
      'AsyncAPI is unregistered. Run nx generate @hao-nx-toolkit/asyncapi:init.',
    );
  }

  try {
    const graph = await createProjectGraphAsync();
    const languages = new Set<string>();
    let models = false;
    for (const { name, data } of Object.values(graph.nodes)) {
      if (data.metadata?.asyncapi !== undefined) {
        await probe(name, () => {
          const metadata = parseAsyncApiContractMetadata(
            data.metadata?.asyncapi,
            name,
          );
          readContractDocuments(tree.root, data.root, metadata);
          if (metadata.ruleset)
            collectRulesets(posix.join(data.root, metadata.ruleset), (file) =>
              readWorkspaceFile(tree.root, file),
            );
          const descriptor = resolveAsyncApiContract(graph, name);
          return (
            descriptor.entry +
            ' → ' +
            descriptor.bundle.target +
            ' → ' +
            descriptor.bundle.output
          );
        });
      }

      const path = posix.join(data.root, codegenManifest);
      const contents = tree.read(path, 'utf8');
      if (contents !== null) {
        await probe(name, async () => {
          const configuration = parseGeneratedConfiguration(
            JSON.parse(contents),
          );
          if (configuration.mode === 'models') {
            models = true;
            languages.add(configuration.language);
          }
          await assertManagedOutput(
            tree.root,
            projectOutput(data.root, configuration),
          );
          return path;
        });
      }
    }
    if (models) await tool('@asyncapi/modelina');
    if (languages.has('go')) await command('go', ['version']);
    if (languages.has('java')) await command('javac', ['-version']);
  } catch (error) {
    logger.warn(
      `AsyncAPI project graph: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
