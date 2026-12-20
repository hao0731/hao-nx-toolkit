import { addProjectConfiguration, getProjects, type Tree } from '@nx/devkit';
import { stringify } from 'yaml';
import { readCodegenManifest } from '../../config/codegen';
import {
  checkLocation,
  checkProjectName,
  projectAt,
  relativePath,
} from '../locations';
import type { CodegenOptions } from './schema';

export default function codegen(tree: Tree, options: CodegenOptions): void {
  const { name, contract, preset, generatedMode = 'committed' } = options;
  checkProjectName(name);
  checkProjectName(contract);
  if (preset !== 'go-grpc') throw new Error('Select the go-grpc preset.');
  const projects = getProjects(tree);
  if (projects.get(contract)?.metadata?.protobuf?.config !== 'buf.yaml') {
    throw new Error(`"${contract}" must be a Protobuf contract project.`);
  }
  const root = relativePath(
    options.directory ?? `libs/generated/protobuf/${name}`,
    '--directory',
  );
  const outputDirectory = relativePath(
    options.outputDirectory ?? 'generated',
    '--outputDirectory',
  );
  if (root === '.' || name === contract)
    throw new Error(
      'Select a separate generated project below the workspace root.',
    );
  const manifest = {
    contract,
    config: 'buf.gen.yaml',
    outputDirectory,
    generatedMode,
  };
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  readCodegenManifest(manifestText, 'protobuf.codegen.json');
  const files = {
    [`${root}/protobuf.codegen.json`]: manifestText,
    [`${root}/buf.gen.yaml`]: stringify({
      version: 'v2',
      plugins: ['protoc-gen-go', 'protoc-gen-go-grpc'].map((local) => ({
        local,
        out: outputDirectory,
        opt: 'paths=source_relative',
      })),
    }),
    ...(generatedMode === 'ephemeral'
      ? {
          [`${root}/.gitignore`]:
            '/' + outputDirectory.replace(/[[\]*?]/g, '\\$&') + '/\n',
        }
      : {}),
  };
  const outputPath = root + '/' + outputDirectory;
  const configPaths = [
    root + '/project.json',
    root + '/package.json',
    ...Object.keys(files),
  ];
  for (const path of [...configPaths, outputPath]) checkLocation(tree, path);
  const existing = projectAt(tree, name, root);
  if (
    existing &&
    Object.entries(files).every(
      ([path, data]) => tree.isFile(path) && tree.read(path, 'utf8') === data,
    )
  )
    return;
  if (
    existing ||
    [...configPaths, outputPath].some(
      (path) => tree.exists(path) || tree.children(path).length > 0,
    )
  ) {
    throw new Error(
      `Cannot scaffold "${name}" over existing project, settings or output files.`,
    );
  }
  for (const project of projects.values()) {
    if (
      project.root !== '.' &&
      (root.startsWith(project.root + '/') ||
        project.root.startsWith(root + '/'))
    ) {
      throw new Error(
        `Generated project "${root}" overlaps "${project.root}".`,
      );
    }
  }
  addProjectConfiguration(tree, name, { root, projectType: 'library' });
  for (const [path, data] of Object.entries(files)) tree.write(path, data);
}
