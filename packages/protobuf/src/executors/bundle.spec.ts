import type { ExecutorContext } from '@nx/devkit';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import bundle from './bundle';

it('rejects overriding the inferred image path at execution time', async () => {
  const root = mkdtempSync(join(tmpdir(), 'protobuf-output-'));
  try {
    mkdirSync(join(root, 'api'));
    writeFileSync(join(root, 'api/buf.yaml'), 'version: v2\n');
    const outputPath = 'dist/contracts/protobuf/api/schema.binpb';
    const data = {
      root: 'api',
      metadata: { protobuf: { config: 'buf.yaml' }, protobufModule: '.' },
      targets: {
        image: {
          executor: '@hao-nx-toolkit/protobuf:bundle',
          options: { outputPath },
          outputs: ['{workspaceRoot}/' + outputPath],
        },
      },
    };
    const context: ExecutorContext = {
      root,
      cwd: root,
      projectName: 'api',
      targetName: 'image',
      target: data.targets.image,
      projectGraph: {
        nodes: { api: { name: 'api', data, type: 'lib' } },
        dependencies: {},
      },
      projectsConfigurations: { version: 2, projects: { api: data } },
      nxJsonConfiguration: {},
      isVerbose: false,
    };
    await expect(
      bundle({ outputPath: 'dist/elsewhere/schema.binpb' }, context),
    ).rejects.toThrow(/Set bundleDirectory in nx.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
