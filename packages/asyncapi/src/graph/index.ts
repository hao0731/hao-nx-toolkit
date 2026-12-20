import type { CreateDependencies, CreateNodesV2 } from '@nx/devkit';

export const createNodesV2: CreateNodesV2 = [
  '{project.json,package.json}',
  () => [],
];

export const createDependencies: CreateDependencies = () => [];
