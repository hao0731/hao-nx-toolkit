import type { ExecutorContext } from '@nx/devkit';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { resolveAsyncApiTool } from '../../tools/resolve';
import { toolVersions } from '../../tools/versions';
import breaking from './breaking';

vi.mock('../../tools/resolve');

const plugin = '@hao-nx-toolkit/asyncapi';
const bundleOutput = 'dist/contracts/orders/asyncapi.yaml';
const reportFile = 'reports/{protocol}/{projectName}.json';

function document(code: Record<string, unknown>) {
  return {
    asyncapi: '3.0.0',
    info: { title: 'Orders', version: '1.0.0' },
    channels: {
      orders: {
        address: 'orders',
        messages: {
          order: {
            payload: {
              $id: 'https://example.org/events/order',
              type: 'object',
              properties: { code },
            },
          },
        },
      },
    },
    operations: {
      receiveOrder: {
        action: 'receive',
        channel: { $ref: '#/channels/orders' },
      },
    },
  };
}

async function compare(
  before: ReturnType<typeof document>,
  after: ReturnType<typeof document>,
) {
  const root = mkdtempSync(join(tmpdir(), 'asyncapi-identifier-'));
  const project = {
    root: 'contracts/orders',
    metadata: { asyncapi: { entry: 'asyncapi.json' } },
    targets: {
      bundle: {
        executor: plugin + ':bundle',
        outputs: ['{workspaceRoot}/' + bundleOutput],
        options: { output: bundleOutput },
      },
    },
  };
  const context: ExecutorContext = {
    root,
    cwd: root,
    projectName: 'orders',
    targetName: 'breaking',
    isVerbose: false,
    nxJsonConfiguration: {},
    projectsConfigurations: { version: 2, projects: { orders: project } },
    projectGraph: {
      nodes: { orders: { name: 'orders', type: 'lib', data: project } },
      dependencies: {},
    },
  };
  vi.mocked(resolveAsyncApiTool).mockImplementation((_, name) => ({
    version: toolVersions[name],
    bin: () => {
      throw new Error('Unexpected binary request');
    },
    load: () => {
      if (name === '@asyncapi/diff')
        return { diff: () => ({ getOutput: () => ({ changes: [] }) }) };
      if (name !== '@asyncapi/parser')
        throw new Error('Unexpected tool ' + name);
      return {
        Parser: class {
          parse(text: string) {
            const payload: ReturnType<typeof document> = JSON.parse(text);
            if (
              payload.channels.orders.messages.order.payload.properties.code
                .$ref === '#/components/schemas/missing'
            ) {
              // The pinned parser rejects this exact fixture with invalid-ref.
              return {
                diagnostics: [
                  {
                    code: 'invalid-ref',
                    path: [
                      'channels',
                      'orders',
                      'messages',
                      'order',
                      'payload',
                      'properties',
                      'code',
                      '$ref',
                    ],
                    message: "'#/components/schemas/missing' does not exist",
                    severity: 0,
                  },
                ],
              };
            }
            return { document: { json: () => payload } };
          }
        },
      };
    },
  }));
  try {
    mkdirSync(dirname(join(root, bundleOutput)), { recursive: true });
    writeFileSync(join(root, bundleOutput), JSON.stringify(after));
    writeFileSync(join(root, 'baseline.json'), JSON.stringify(before));
    const result = await breaking(
      { baselineFile: 'baseline.json', format: 'json', reportFile },
      context,
    );
    const report = JSON.parse(
      readFileSync(join(root, 'reports/asyncapi/orders.json'), 'utf8'),
    );
    return { result, report };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it('reports a validated counterexample for a type break under a schema identifier', async () => {
  const { result, report } = await compare(
    document({ type: 'string' }),
    document({ type: 'integer' }),
  );
  expect(result.success).toBe(false);
  expect(report.findings).toContainEqual(
    expect.objectContaining({
      ruleId: 'payload-type-changed',
      schemaPath: '/properties/code/type',
      classification: 'breaking',
      counterexample: { code: expect.any(String) },
    }),
  );
});

it('fails with an input error for an unresolved local pointer in an identified saved baseline', async () => {
  const { result, report } = await compare(
    document({ $ref: '#/components/schemas/missing' }),
    document({ type: 'string' }),
  );

  expect(result.success).toBe(false);
  expect(report).toMatchObject({
    status: 'error',
    decision: 'fail',
    success: false,
    findings: [
      expect.objectContaining({
        ruleId: 'comparison-error',
        message: expect.stringContaining(
          "channels.orders.messages.order.payload.properties.code.$ref: '#/components/schemas/missing' does not exist",
        ),
      }),
    ],
  });
});
