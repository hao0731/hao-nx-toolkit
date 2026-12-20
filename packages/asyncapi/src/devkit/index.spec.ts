import { expect, it } from 'vitest';
import type { ProjectGraph } from '@nx/devkit';
import {
  createBundleDependency,
  createBundleInput,
  resolveAsyncApiContract,
} from './index';

it('describes the resolved bundle target and its task linkage for a renamed AsyncAPI contract', () => {
  const graph: ProjectGraph = {
    nodes: {
      events: {
        name: 'events',
        type: 'lib',
        data: {
          root: 'contracts/events',
          metadata: { asyncapi: { entry: 'native.yaml' } },
          targets: {
            'event-bundle': {
              executor: '@hao-nx-toolkit/asyncapi:bundle',
              options: { output: 'build output/events/asyncapi.yaml' },
              outputs: ['{workspaceRoot}/build output/events/asyncapi.yaml'],
            },
          },
        },
      },
    },
    dependencies: {},
  };
  const descriptor = resolveAsyncApiContract(graph, 'events');
  expect(descriptor).toEqual({
    protocol: 'asyncapi',
    name: 'events',
    root: 'contracts/events',
    entry: 'contracts/events/native.yaml',
    bundle: {
      target: 'event-bundle',
      output: 'build output/events/asyncapi.yaml',
    },
  });
  expect(createBundleDependency(descriptor)).toEqual({
    projects: ['events'],
    target: 'event-bundle',
    params: 'ignore',
  });
  expect(createBundleInput(descriptor)).toEqual({
    dependentTasksOutputFiles: '**/asyncapi.yaml',
  });
});
