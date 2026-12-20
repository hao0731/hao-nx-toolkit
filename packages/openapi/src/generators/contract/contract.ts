import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import {
  addProjectConfiguration,
  createProjectGraphAsync,
  getProjects,
  readNxJson,
  type Tree,
} from '@nx/devkit';
import { stringify } from 'yaml';
import {
  normalizeRelativePath,
  parseOpenApiPluginOptions,
  resolveWorkspacePath,
} from '../../config';
import { readChoice, readString } from '../../config/values';
import { validateContractBundle } from '../preflight';
import type { ContractGeneratorSchema } from './schema';

function createDocuments(
  options: Required<
    Pick<
      ContractGeneratorSchema,
      'title' | 'apiVersion' | 'specVersion' | 'layout' | 'format'
    >
  >,
): Record<string, object> {
  const { title, apiVersion, specVersion, layout, format } = options;
  const modular = layout === 'modular';
  const schema = {
    type: 'object',
    required: ['status'],
    properties: { status: { type: 'string' } },
  };
  const parameter = {
    in: 'query',
    name: 'verbose',
    description: 'Include additional status details.',
    schema: { type: 'boolean' },
  };
  const response = {
    description: 'The API is available.',
    content: {
      'application/json': {
        schema: modular ? { $ref: `../schemas/status.${format}` } : schema,
      },
    },
  };
  const path = {
    get: {
      operationId: 'getStatus',
      summary: 'Get API status',
      parameters: [
        modular ? { $ref: `../parameters/verbose.${format}` } : parameter,
      ],
      responses: {
        '200': modular ? { $ref: `../responses/status.${format}` } : response,
        '400': { description: 'The request was invalid.' },
      },
    },
  };
  const document = {
    openapi: specVersion,
    info: {
      title,
      version: apiVersion,
      license: { name: 'MIT', url: 'https://opensource.org/license/mit' },
    },
    servers: [{ url: 'https://api.example.org' }],
    security: [],
    paths: {
      '/status': modular ? { $ref: `./paths/status.${format}` } : path,
    },
  };
  return {
    [`openapi.${format}`]: document,
    ...(modular
      ? {
          [`paths/status.${format}`]: path,
          [`parameters/verbose.${format}`]: parameter,
          [`responses/status.${format}`]: response,
          [`schemas/status.${format}`]: schema,
        }
      : {}),
  };
}

function validateLocations(tree: Tree, root: string, files: Iterable<string>) {
  const paths = [...files, `${root}/project.json`];
  for (const file of paths) {
    for (
      let parent = posix.dirname(file);
      parent !== '.';
      parent = posix.dirname(parent)
    ) {
      if (tree.isFile(parent)) {
        throw new Error(
          `Directory "${parent}" is an existing file. Choose a different --directory.`,
        );
      }
    }
  }

  // In-memory Trees can have a virtual root. Check filesystem links for real workspaces.
  if (existsSync(tree.root)) {
    resolveWorkspacePath(tree.root, root, 'directory');
    for (const file of paths) {
      resolveWorkspacePath(tree.root, file, file);
    }
  }
}

export default async function contractGenerator(
  tree: Tree,
  options: ContractGeneratorSchema,
): Promise<void> {
  const {
    name,
    directory = `contracts/openapi/${name}`,
    title = name,
    apiVersion = '1.0.0',
    specVersion = '3.0.3',
    layout = 'modular',
    format = 'yaml',
  } = options;
  if (
    typeof name !== 'string' ||
    !/^(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)
  ) {
    throw new Error(
      'name must be an Nx project name such as "shipping-api" or "@scope/shipping-api".',
    );
  }
  if (
    typeof specVersion !== 'string' ||
    !/^3\.0\.(?:0|[1-9][0-9]*)$/.test(specVersion)
  ) {
    throw new Error(
      'specVersion must be an OpenAPI 3.0.x version, such as 3.0.3.',
    );
  }
  readString(title, 'title');
  readString(apiVersion, 'apiVersion');
  readChoice(format, ['yaml', 'json'], 'format');
  readChoice(layout, ['modular', 'single'], 'layout');
  if (options.tags !== undefined && typeof options.tags !== 'string') {
    throw new Error('tags must be a comma-separated string.');
  }

  const root = normalizeRelativePath(directory, 'directory');
  const tags = [
    ...new Set([
      'type:contract',
      'protocol:openapi',
      ...(options.tags ?? '')
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    ]),
  ];
  const entry = `openapi.${format}`;
  const redoclyConfig = 'redocly.yaml';
  const documents = createDocuments({
    title,
    apiVersion,
    specVersion,
    layout,
    format,
  });
  const files = new Map(
    Object.entries(documents).map(([file, document]) => [
      `${root}/${file}`,
      format === 'json'
        ? JSON.stringify(document, null, 2) + '\n'
        : stringify(document),
    ]),
  );
  files.set(
    `${root}/${redoclyConfig}`,
    stringify({ extends: ['recommended'] }),
  );

  validateLocations(tree, root, files.keys());

  const projects = getProjects(tree);
  const existing = projects.get(name);
  if (existing) {
    if (existing.root !== root) {
      throw new Error(
        `Project "${name}" already exists at "${existing.root}". Choose a different --name.`,
      );
    }
    if (
      existing.projectType !== 'library' ||
      existing.metadata?.openapi?.entry !== entry ||
      existing.metadata.openapi.redoclyConfig !== redoclyConfig ||
      !tags.every((tag) => existing.tags?.includes(tag))
    ) {
      throw new Error(
        `Project "${name}" at "${root}" has conflicting projectType, tags, or metadata.openapi. Edit its project configuration directly or choose another --name and --directory.`,
      );
    }
    for (const [file, content] of files) {
      if (!tree.isFile(file) || tree.read(file, 'utf-8') !== content) {
        throw new Error(
          `Project "${name}" already exists and "${file}" differs from the requested scaffold. Edit the project files directly or choose another --name and --directory.`,
        );
      }
    }
    return;
  }

  const occupant = [...projects].find(([, project]) => project.root === root);
  if (occupant && occupant[0] !== name) {
    throw new Error(
      `Directory "${root}" already contains project "${occupant[0]}". Choose a different --directory.`,
    );
  }

  for (const file of files.keys()) {
    if (tree.exists(file)) {
      throw new Error(
        `Cannot create contract "${name}": "${file}" already exists. Choose a different --directory or use openapi:adopt for an existing specification.`,
      );
    }
  }

  const registration = readNxJson(tree)?.plugins?.find(
    (plugin) =>
      (typeof plugin === 'string' ? plugin : plugin.plugin) ===
      '@hao-nx-toolkit/openapi',
  );
  const graph =
    registration && existsSync(tree.root)
      ? await createProjectGraphAsync()
      : undefined;
  if (graph) {
    for (const [key, node] of Object.entries(graph.nodes)) {
      projects.set(key, node.data);
    }
  }
  const project = {
    root,
    projectType: 'library' as const,
    tags,
    metadata: { openapi: { entry, redoclyConfig } },
  };
  await validateContractBundle(
    tree,
    parseOpenApiPluginOptions(
      typeof registration === 'object' ? registration.options : undefined,
    ),
    projects,
    graph,
    name,
    project,
    [...files.keys(), `${root}/project.json`],
    { proposedSourcesAreKnown: true },
  );
  addProjectConfiguration(tree, name, project);

  for (const [file, content] of files) {
    tree.write(file, content);
  }
}
