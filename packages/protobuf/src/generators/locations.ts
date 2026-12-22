import { getProjects, type ProjectGraph, type Tree } from '@nx/devkit';
import { lstatSync } from 'node:fs';
import { join, posix } from 'node:path';

export function checkProjectName(name: string): void {
  if (
    typeof name !== 'string' ||
    !/^(?:@[\w][\w.-]*\/)?[A-Za-z0-9][\w.-]*$/.test(name)
  ) {
    throw new Error('Choose a valid Nx project name such as status-api.');
  }
}

export function relativePath(input: unknown, label: string): string {
  if (
    typeof input !== 'string' ||
    !input ||
    input !== input.trim() ||
    /[\\:]/.test(input) ||
    input.includes('\0') ||
    posix.isAbsolute(input) ||
    input.split('/').includes('..')
  ) {
    throw new Error(`${label} must be a relative path inside the workspace.`);
  }
  return posix.normalize(input).replace(/\/$/, '');
}

export function checkLocation(tree: Tree, path: string): void {
  for (let segment = path; segment !== '.'; segment = posix.dirname(segment)) {
    if (
      lstatSync(join(tree.root, segment), {
        throwIfNoEntry: false,
      })?.isSymbolicLink()
    ) {
      throw new Error(`Cannot use symbolic link "${segment}".`);
    }
    if (segment !== path && tree.isFile(segment)) {
      throw new Error(`Parent "${segment}" is an existing file.`);
    }
  }
}

export function projectAt(
  tree: Tree,
  name: string,
  directory: string,
  graph?: ProjectGraph,
) {
  const projects = graph
    ? new Map(Object.values(graph.nodes).map(({ name, data }) => [name, data]))
    : getProjects(tree);
  const existing = projects.get(name);
  if (existing && existing.root !== directory) {
    throw new Error(`Project "${name}" already exists at "${existing.root}".`);
  }
  const occupant = [...projects].find(
    ([key, project]) => key !== name && project.root === directory,
  );
  if (occupant)
    throw new Error(
      `Directory "${directory}" already contains project "${occupant[0]}".`,
    );
  return existing;
}
