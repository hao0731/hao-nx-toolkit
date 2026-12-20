import { addProjectConfiguration, getProjects, type Tree } from '@nx/devkit';
import { stringify } from 'yaml';
import { readLocalTemplate } from '../../config/template';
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
  if (preset !== 'go-grpc' && preset !== 'java-grpc' && preset !== 'custom')
    throw new Error('Select the go-grpc, java-grpc or custom preset.');
  if (options.template !== undefined && preset !== 'custom') {
    throw new Error('Use --template with the custom preset.');
  }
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
  const templateText =
    preset === 'custom'
      ? readCustomTemplate(tree, options.template, outputDirectory)
      : stringify({
          version: 'v2',
          plugins:
            preset === 'java-grpc'
              ? [
                  {
                    protoc_builtin: 'java',
                    out: outputDirectory + '/messages',
                  },
                  {
                    local: 'protoc-gen-grpc-java',
                    out: outputDirectory + '/grpc',
                  },
                ]
              : ['protoc-gen-go', 'protoc-gen-go-grpc'].map((local) => ({
                  local,
                  out: outputDirectory,
                  opt: 'paths=source_relative',
                })),
        });
  const files = {
    [`${root}/protobuf.codegen.json`]: manifestText,
    [`${root}/buf.gen.yaml`]: templateText,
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

function readCustomTemplate(
  tree: Tree,
  option: string | undefined,
  output: string,
): string {
  if (option === undefined) {
    throw new Error('Supply a workspace-relative Buf v2 file via --template.');
  }
  const file = relativePath(option, '--template');
  checkLocation(tree, file);
  if (!tree.isFile(file)) throw new Error(`Missing Buf template "${file}".`);
  const source = tree.read(file, 'utf8') ?? '';
  readLocalTemplate(source, file, output);
  return source;
}
