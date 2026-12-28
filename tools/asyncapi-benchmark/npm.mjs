import { dirname, join } from 'node:path';

export function npmInvocation(args) {
  if (process.platform !== 'win32') return ['npm', args];
  // The Windows Node distribution ships the npm CLI next to node.exe.
  return [
    process.execPath,
    [
      join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
      ...args,
    ],
  ];
}
