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

it('records hidden contracts in the historical plugin scope with ordered exclusions', () => {
  const entries = new Map<string, string>();
  entries.set(
    'nx.json',
    JSON.stringify({
      plugins: [
        {
          plugin: '@hao-nx-toolkit/asyncapi',
          include: ['**/project.json', '!public/**'],
          exclude: ['**/archive/**', '!**/archive/current/**'],
        },
      ],
    }),
  );
  for (const [root, name] of [
    ['.contracts/news', 'news'],
    ['.contracts/archive/old', 'old'],
    ['.contracts/archive/current', 'current'],
    ['public/events', 'events'],
  ]) {
    entries.set(
      root + '/project.json',
      JSON.stringify({
        name,
        metadata: { asyncapi: { entry: 'events.yaml' } },
      }),
    );
    entries.set(root + '/events.yaml', 'asyncapi: 3.0.0');
  }
  const files = [...entries.keys()];
  const { inventory } = historicalInventory({
    sha: 'previous',
    paths: files,
    files,
    read: (file) => {
      const text = entries.get(file);
      return text === undefined ? undefined : Buffer.from(text);
    },
  });

  expect(inventory).toEqual(
    new Map([
      ['news', { entry: '.contracts/news/events.yaml' }],
      ['current', { entry: '.contracts/archive/current/events.yaml' }],
    ]),
  );
});
