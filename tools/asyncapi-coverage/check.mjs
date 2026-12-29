import { readFileSync } from 'node:fs';

const coverageFile = (name) =>
  new URL(`../../docs/asyncapi/coverage/${name}`, import.meta.url);

const { objects, specification } = JSON.parse(
  readFileSync(coverageFile('3.0.0-fields.json'), 'utf8'),
);
const inventory = new Set(
  Object.entries(objects).flatMap(([object, fields]) =>
    fields.map((field) => `${object}.${field}`),
  ),
);
const statuses = new Set(['Native', 'Semantic', 'Review', 'Excluded']);
const header = '| Object | Fields | Coverage | Rule or reason |';
const [file] = process.argv.slice(2);
const matrix = readFileSync(
  file === '-' ? 0 : (file ?? coverageFile('3.0.0.md')),
  'utf8',
);
const lines = matrix.split(/\r?\n/);
const start = lines.indexOf(header);
const covered = new Set();
const errors = [];

for (
  let index = start + 2;
  start !== -1 && lines[index]?.startsWith('|');
  index++
) {
  const columns = lines[index]
    .split('|')
    .slice(1, -1)
    .map((value) => value.trim());
  const [object, fields, status, reason] = columns;
  if (columns.length !== 4 || !/^`[^`]+`(?:, `[^`]+`)*$/.test(fields)) {
    errors.push(`Invalid matrix row: ${index + 1}`);
    continue;
  }
  for (const [, name] of fields.matchAll(/`([^`]+)`/g)) {
    const key = `${object}.${name}`;
    if (!inventory.has(key)) errors.push(`Unknown field: ${key}`);
    if (covered.has(key)) errors.push(`Duplicate field: ${key}`);
    if (!statuses.has(status)) errors.push(`Invalid coverage: ${key}`);
    if (!reason) errors.push(`Missing reason: ${key}`);
    covered.add(key);
  }
}

for (const key of inventory) {
  if (!covered.has(key)) errors.push(`Uncovered field: ${key}`);
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log(
    `AsyncAPI ${specification.version}: ${inventory.size} fields accounted for.`,
  );
}
