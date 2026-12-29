import { replay, withReplayValidator } from './audit.mjs';
import { compareRuns } from './compare-runs.mjs';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { measure } from './measure.mjs';
import { score } from './score.mjs';
import { defaultNx } from './workspace.mjs';

const [, , command, ...argv] = process.argv;
let result;
if (command === 'score' && argv.length === 1) {
  result = score(JSON.parse(readFileSync(argv[0], 'utf8')));
} else if (command === 'compare' && argv.length === 2) {
  result = compareRuns(
    ...argv.map((path) => JSON.parse(readFileSync(path, 'utf8'))),
  );
} else if (command === 'replay' && argv.length === 1) {
  const input = JSON.parse(readFileSync(argv[0], 'utf8'));
  result = await withReplayValidator((Ajv) => replay(Ajv, input));
} else if (command === 'run') {
  const { values: options } = parseArgs({
    args: argv,
    options: {
      package: { type: 'string' },
      revision: { type: 'string' },
      case: { type: 'string' },
      'nx-version': { type: 'string', default: defaultNx },
      repeat: { type: 'string', default: '1' },
    },
  });
  if (!options.package || !options.revision)
    throw new Error('run requires --package and --revision.');
  if (options.repeat !== '1' && options.repeat !== '2')
    throw new Error('--repeat must be 1 or 2.');
  result = await measure({
    reference: options.package,
    revision: options.revision,
    nxVersion: options['nx-version'],
    selection: options.case,
    repeat: Number(options.repeat),
  });
} else {
  throw new Error(
    'Use run --package <tgz or package@version> --revision <id> score <report.json> compare <before.json> <after.json> or replay <counterexample.json>.',
  );
}
console.log(JSON.stringify(result, null, 2));
