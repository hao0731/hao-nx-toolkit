import {
  addProjectConfiguration,
  readNxJson,
  type ProjectConfiguration,
  type Tree,
} from '@nx/devkit';
import {
  checkLocation,
  checkProjectName,
  projectAt,
  relativePath,
} from '../locations';
import {
  assertProspectiveContract,
  effectiveWorkspaceGraph,
  preflightContract,
} from './preflight';
import {
  candidateProject,
  validateProspectivePeerGraph,
} from '../prospective-graph';
import type { ContractOptions } from './schema';

const dotted = /^[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*$/;

export default async function contractGenerator(
  tree: Tree,
  options: ContractOptions,
): Promise<void> {
  const {
    name,
    package: packageName = 'api.v1',
    goPackage,
    javaPackage,
  } = options;
  checkProjectName(name);
  const root = relativePath(
    options.directory ?? `contracts/protobuf/${name}`,
    '--directory',
  );
  if (root === '.')
    throw new Error('Choose a contract directory below the workspace root.');
  if (!dotted.test(packageName))
    throw new Error('Set --package to a Protobuf package such as api.v1.');
  if (
    goPackage !== undefined &&
    !/^[\w.-]+(?:\/[\w.-]+)+(?:;[A-Za-z_]\w*)?$/.test(goPackage)
  ) {
    throw new Error(
      'Set --goPackage to a Go import path such as example.com/api;apiv1.',
    );
  }
  if (javaPackage !== undefined && !dotted.test(javaPackage)) {
    throw new Error(
      'Set --javaPackage to a Java package such as com.example.api.v1.',
    );
  }
  if (options.tags !== undefined && typeof options.tags !== 'string') {
    throw new Error('Set --tags to a comma-separated list.');
  }
  const tags = [
    ...new Set(
      (options.tags ?? '')
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
  const config = 'buf.yaml';
  const files = {
    [`${root}/${config}`]:
      'version: v2\nmodules:\n  - path: proto\nlint:\n  use:\n    - STANDARD\nbreaking:\n  use:\n    - FILE\n',
    [`${root}/proto/${packageName.replaceAll('.', '/')}/api.proto`]: [
      'syntax = "proto3";',
      '',
      `package ${packageName};`,
      ...(goPackage || javaPackage ? [''] : []),
      ...(goPackage ? [`option go_package = "${goPackage}";`] : []),
      ...(javaPackage
        ? [
            'option java_multiple_files = true;',
            `option java_package = "${javaPackage}";`,
          ]
        : []),
      '',
      'service StatusService {',
      '  rpc GetStatus(GetStatusRequest) returns (GetStatusResponse);',
      '}',
      '',
      'message GetStatusRequest {}',
      '',
      'message GetStatusResponse {',
      '  string status = 1;',
      '}',
      '',
    ].join('\n'),
  };
  const paths = [
    `${root}/project.json`,
    `${root}/package.json`,
    ...Object.keys(files),
  ];
  for (const path of paths) checkLocation(tree, path);
  const existing = projectAt(tree, name, root);
  if (existing) {
    if (
      existing.projectType === 'library' &&
      existing.metadata?.protobuf?.config === config &&
      tags.every((tag) => existing.tags?.includes(tag)) &&
      Object.entries(files).every(
        ([path, data]) => tree.isFile(path) && tree.read(path, 'utf8') === data,
      )
    )
      return;
    throw new Error(
      `Project "${name}" already exists with a different contract. Use protobuf:adopt for existing sources.`,
    );
  }
  for (const path of paths) {
    if (tree.exists(path))
      throw new Error(
        `Cannot create contract because "${path}" already exists.`,
      );
  }
  const graph = await effectiveWorkspaceGraph(tree);
  await preflightContract(tree, paths[0], root, name, { tags }, {}, [], {
    graph,
    creating: true,
  });
  const project: ProjectConfiguration = {
    root,
    projectType: 'library',
    tags,
    metadata: { protobuf: { config } },
  };
  if (graph) {
    const nx = readNxJson(tree) ?? {};
    await validateProspectivePeerGraph(
      tree,
      nx,
      { ...candidateProject(tree, name, project), ...files },
      name,
      root,
      (resolved) => assertProspectiveContract(nx, paths[0], name, resolved),
    );
  }
  addProjectConfiguration(tree, name, project);
  for (const [path, data] of Object.entries(files)) tree.write(path, data);
}
