import { readFile } from 'node:fs/promises';

const realContracts = [
  {
    id: 'kraken-reply-route',
    filename: 'kraken-websocket.yml',
    operation: 'receivePing',
    channel: 'pong',
    direction: 'send',
    expected: 'breaking',
    reason:
      'The responder previously sent Pong to /. The new fixed reply address /pong is a different destination.',
    change(document) {
      document.channels.pong.address = '/pong';
    },
  },
  {
    id: 'gemini-description',
    filename: 'gemini-websocket.yml',
    operation: 'sendMarketData',
    channel: 'marketDataV1',
    component: 'marketData',
    direction: 'send',
    expected: 'compatible',
    reason:
      'The message description changes while address, operation, bindings and schema remain equivalent.',
    change(document) {
      document.components.messages.marketData.description +=
        ' This feed delivers incremental market updates.';
    },
  },
];

export const externalCaseIds = realContracts.map(({ id }) => id);

export async function readExternalPairs(parseYaml, filter) {
  const selected = realContracts.filter(({ id }) => !filter || filter === id);
  return Promise.all(
    selected.map(async ({ id, filename, change, ...observation }) => {
      const text = await readFile(
        new URL('./fixtures/' + filename, import.meta.url),
        'utf8',
      );
      const before = parseYaml(text);
      const after = structuredClone(before);
      change(after);
      return [
        id,
        {
          before,
          after,
          payloads: new Map(),
          rows: [
            {
              ...observation,
              id,
              cohort: 'extended',
              supportedExpectation: true,
            },
          ],
        },
      ];
    }),
  );
}
