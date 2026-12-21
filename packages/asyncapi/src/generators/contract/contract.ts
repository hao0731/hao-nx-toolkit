import {
  addProjectConfiguration,
  getProjects,
  readNxJson,
  readJson,
  type Tree,
} from '@nx/devkit';
import { posix } from 'node:path';
import {
  readAsyncApiPluginOptions,
  asyncapiPlugin,
  matchesPluginManifest,
  parseAsyncApiPluginOptions,
} from '../../config/plugin';
import { preflightContractDefaults } from '../../config/target-defaults';
import { resolveAsyncApiBundle } from '../../devkit/contract';
import {
  assertContractTargetAvailable,
  contractTargets,
} from '../../config/contract-targets';
import { validateProjectWrites } from '../prospective-graph';
import { preflightBundle } from '../output-preflight';
import { stringify } from 'yaml';
import { checkLocation, projectName, relativePath } from '../paths';

export interface ContractOptions {
  name: string;
  directory?: string;
  tags?: string;
  format?: 'yaml' | 'json';
  layout?: 'single' | 'modular';
}

export default async function contract(tree: Tree, options: ContractOptions) {
  const name = projectName(options.name);
  const root = relativePath(
    options.directory ?? `contracts/asyncapi/${name}`,
    'directory',
  );
  const { format = 'yaml', layout = 'single' } = options;
  if (format !== 'yaml' && format !== 'json')
    throw new Error('format must be yaml or json.');
  if (layout !== 'single' && layout !== 'modular')
    throw new Error('layout must be single or modular.');
  const suppliedTags = (options.tags ?? '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
  const classification = suppliedTags.filter((tag) =>
    /^(scope|kind|lang):/.test(tag),
  );
  if (
    classification.length > 1 ||
    classification.some(
      (tag) =>
        ![
          'scope:shared',
          'kind:workspace',
          'lang:golang',
          'lang:typescript',
        ].includes(tag),
    )
  ) {
    throw new Error('Choose one supported classification tag.');
  }
  const tags = [
    ...new Set([
      classification[0] ?? 'scope:shared',
      'role:production',
      ...suppliedTags,
    ]),
  ];
  if (tags.some((tag) => tag.startsWith('role:') && tag !== 'role:production'))
    throw new Error('Contracts use the role:production tag.');

  const entry = `asyncapi.${format}`;
  const ruleset = '.spectral.yaml';
  const schemaPath = `schemas/status.${format}`;
  const payload = {
    type: 'object',
    required: ['status'],
    properties: { status: { type: 'string' } },
  };
  const document = {
    asyncapi: '3.0.0',
    info: { title: name, version: '1.0.0' },
    defaultContentType: 'application/json',
    channels: {
      statusChanged: {
        address: 'status.changed',
        messages: {
          StatusChanged: {
            name: 'StatusChanged',
            payload:
              layout === 'modular' ? { $ref: './' + schemaPath } : payload,
          },
        },
      },
    },
    operations: {
      publishStatus: {
        action: 'send',
        channel: { $ref: '#/channels/statusChanged' },
        messages: [{ $ref: '#/channels/statusChanged/messages/StatusChanged' }],
      },
    },
  };
  const serialize = (value: object) =>
    format === 'json'
      ? JSON.stringify(value, null, 2) + '\n'
      : stringify(value);
  const files = new Map([
    [posix.join(root, entry), serialize(document)],
    [
      posix.join(root, ruleset),
      stringify({
        rules: {
          'contract-title': {
            description: 'Declare a nonempty contract title.',
            severity: 'error',
            given: '$.info.title',
            then: { function: 'truthy' },
          },
        },
      }),
    ],
  ]);
  if (layout === 'modular')
    files.set(posix.join(root, schemaPath), serialize(payload));

  const projectFile = posix.join(root, 'project.json');
  for (const path of [projectFile, ...files.keys()]) checkLocation(tree, path);

  const projects = getProjects(tree);
  const existing = projects.get(name);
  if (existing) {
    if (
      existing.root === root &&
      existing.metadata?.asyncapi?.entry === entry &&
      existing.metadata.asyncapi.ruleset === ruleset &&
      tags.every((tag) => existing.tags?.includes(tag)) &&
      [...files].every(
        ([path, value]) =>
          tree.isFile(path) && tree.read(path, 'utf8') === value,
      )
    )
      return;
    throw new Error(
      `Project "${name}" already exists with conflicting configuration or files. Choose a different name or directory.`,
    );
  }
  const occupied = [...projects.values()].find(
    (project) => project.root === root,
  );
  if (
    occupied ||
    [projectFile, ...files.keys()].some((path) => tree.exists(path))
  ) {
    throw new Error(
      `Cannot create "${name}" in "${root}" because a project or scaffold path is in use. Choose a different directory or run asyncapi:adopt.`,
    );
  }

  const nx = readNxJson(tree) ?? {};
  const registration = nx.plugins?.find(
    (plugin) =>
      (typeof plugin === 'string' ? plugin : plugin.plugin) === asyncapiPlugin,
  );
  const plugin = registration ? readAsyncApiPluginOptions(nx) : undefined;
  if (!registration || matchesPluginManifest(projectFile, registration)) {
    const contractOptions = plugin ?? parseAsyncApiPluginOptions();
    const packageFile = posix.join(root, 'package.json');
    const manifest =
      (!registration || matchesPluginManifest(packageFile, registration)) &&
      tree.exists(packageFile)
        ? readPackageManifest(tree, packageFile)
        : undefined;
    if (manifest?.nx?.metadata?.asyncapi !== undefined) {
      throw new Error(
        `${packageFile} already declares metadata.asyncapi. Use asyncapi:adopt for existing sources.`,
      );
    }
    for (const [target, kind] of contractTargets(contractOptions)) {
      assertContractTargetAvailable(
        projectFile,
        target,
        kind,
        undefined,
        manifest,
      );
    }
    if (plugin)
      preflightContractDefaults(nx, { name, root, tags }, plugin, [
        manifest?.nx?.targets,
      ]);
  }
  if (!plugin) resolveAsyncApiBundle(name);
  await preflightBundle(tree, projects, name, root, plugin, files.keys());

  await validateProjectWrites(
    tree,
    nx,
    name,
    root,
    plugin
      ? contractTargets(plugin).map(([target, kind]) => [
          target,
          asyncapiPlugin + ':' + kind,
        ])
      : [],
    (candidate) => {
      addProjectConfiguration(candidate, name, {
        root,
        projectType: 'library',
        tags,
        metadata: { asyncapi: { entry, ruleset } },
      });
      for (const [path, content] of files) candidate.write(path, content);
    },
  );
}

function readPackageManifest(tree: Tree, file: string) {
  checkLocation(tree, file);
  return readJson<
    NonNullable<Parameters<typeof assertContractTargetAvailable>[4]>
  >(tree, file);
}
