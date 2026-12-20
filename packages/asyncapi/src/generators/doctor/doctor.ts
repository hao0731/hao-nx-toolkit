import {
  createProjectGraphAsync,
  logger,
  readNxJson,
  type Tree,
} from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import {
  asyncapiPlugin,
  readAsyncApiPluginOptions,
  resolveAsyncApiContract,
} from '../../devkit';
import { resolveAsyncApiTool, type AsyncApiTool } from '../../tools/resolve';

export default async function doctorGenerator(tree: Tree): Promise<void> {
  function probe(name: string, read: () => string) {
    try {
      logger.info(`${name}: ${read()}`);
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

  tool('@asyncapi/parser');
  tool('@asyncapi/bundler');
  tool('@stoplight/spectral-cli');
  command('git', ['--version']);

  const config = readNxJson(tree) ?? {};
  const registered = config.plugins?.some(
    (entry) =>
      (typeof entry === 'string' ? entry : entry.plugin) === asyncapiPlugin,
  );
  if (registered) {
    probe('AsyncAPI settings', () =>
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
      const settings = data.metadata?.asyncapi as
        { entry?: string } | undefined;
      const contractEntry = settings?.entry;
      if (contractEntry) {
        probe(name, () => {
          const entry = join(data.root, contractEntry);
          if (!tree.exists(entry))
            throw new Error(`Missing contract entry ${entry}.`);
          const descriptor = resolveAsyncApiContract(graph, name);
          return `${entry} → ${descriptor.bundle.target} → ${descriptor.bundle.output}`;
        });
      }

      const path = join(data.root, 'asyncapi.codegen.json');
      const contents = tree.read(path, 'utf8');
      if (contents !== null) {
        probe(name, () => {
          const configuration = JSON.parse(contents);
          if (configuration.mode === 'models') models = true;
          if (configuration.language) languages.add(configuration.language);
          return path;
        });
      }
    }
    if (models) tool('@asyncapi/modelina');
    if (languages.has('go')) command('go', ['version']);
    if (languages.has('java')) command('javac', ['-version']);
  } catch (error) {
    logger.warn(
      `AsyncAPI project graph: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
