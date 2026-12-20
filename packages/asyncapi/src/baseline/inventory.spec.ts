import { expect, it } from 'vitest';
import { historicalInventory } from './inventory';
import type { GitBaseline } from './git';

function baseline(configuration?: object): GitBaseline {
  const paths = configuration ? ['nx.json'] : [];
  return {
    sha: 'previous',
    paths,
    files: paths,
    read: (path) =>
      path === 'nx.json' && configuration
        ? Buffer.from(JSON.stringify(configuration))
        : undefined,
  };
}

it('requires a managed historical inventory before treating a project as new', () => {
  expect(() => historicalInventory(baseline())).toThrow(
    'has no AsyncAPI plugin registration',
  );
  expect(() => historicalInventory(baseline({ plugins: [] }))).toThrow(
    'has no AsyncAPI plugin registration',
  );
  expect(
    historicalInventory(
      baseline({
        plugins: ['@hao-nx-toolkit/asyncapi'],
      }),
    ).inventory.size,
  ).toBe(0);
});
