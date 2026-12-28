import type { ExecutorContext } from '@nx/devkit';
import { afterEach, expect, it, vi } from 'vitest';
import { emitReport, finishReport, startReport } from './report';

const context: ExecutorContext = {
  root: process.cwd(),
  cwd: process.cwd(),
  isVerbose: false,
  nxJsonConfiguration: {},
  projectsConfigurations: { version: 2, projects: {} },
  projectGraph: { nodes: {}, dependencies: {} },
};

afterEach(() => vi.restoreAllMocks());

it('reports parser schema ID renumbering without semantic context', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const report = startReport('events');
  report.findings.push({
    severity: 'non-breaking',
    classification: 'non-breaking',
    action: 'pass',
    classificationSource: 'payload-analyzer',
    nativeClassification: 'unclassified',
    analyzer: { name: 'builtin', version: '1' },
    ruleId: 'parser-schema-id-renumbered',
    location: '/components/schemas/Event/x-parser-schema-id',
    message: 'The parser renumbered an anonymous schema ID.',
  });
  finishReport(report);

  await emitReport(context, report);

  expect(log).toHaveBeenCalledWith(
    '[non-breaking/pass] parser-schema-id-renumbered /components/schemas/Event/x-parser-schema-id [builtin@1; native: unclassified]: The parser renumbered an anonymous schema ID.',
  );
});

it.each([
  { schemaPath: '', displayPath: '/' },
  { schemaPath: '/properties/id', displayPath: '/properties/id' },
])(
  'reports semantic context for schema path "$displayPath"',
  async ({ schemaPath, displayPath }) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const report = startReport('events');
    report.findings.push({
      severity: 'breaking',
      classification: 'breaking',
      action: 'warn',
      classificationSource: 'payload-analyzer',
      nativeClassification: 'unclassified',
      analyzer: { name: 'builtin', version: '1' },
      ruleId: 'payload-type-changed',
      operation: 'sendEvent',
      direction: 'send',
      schemaPath,
      location: '/components/messages/Event/payload',
      message: 'The payload type changed.',
    });
    finishReport(report);

    await emitReport(context, report);

    expect(log).toHaveBeenCalledWith(
      `[breaking/warn] payload-type-changed /components/messages/Event/payload [builtin@1 sendEvent send ${displayPath}; native: unclassified]: The payload type changed.`,
    );
  },
);

it('prints both formats and the affected use for an unresolved dialect change', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const report = startReport('events');
  report.findings.push({
    severity: 'review-required',
    classification: 'unclassified',
    action: 'warn',
    ruleId: 'payload-dialect-changed',
    operation: 'sendEvent',
    messageName: 'order',
    direction: 'send',
    schemaPath: '',
    schemaFormats: {
      before: {
        mediaType: 'application/vnd.aai.asyncapi+json;version=3.0.0',
        dialect: 'asyncapi-3.0.0',
      },
      after: {
        mediaType: 'application/schema+yaml;version=draft-07',
        dialect: 'json-schema-draft-07',
      },
    },
    location: '/channels/events/messages/order/payload',
    message: 'The payload uses different schema dialects.',
  });
  finishReport(report);

  await emitReport(context, report);

  expect(log).toHaveBeenCalledWith(
    '[unclassified/warn] payload-dialect-changed /channels/events/messages/order/payload [sendEvent send order /; formats: application/vnd.aai.asyncapi+json;version=3.0.0 (asyncapi-3.0.0) -> application/schema+yaml;version=draft-07 (json-schema-draft-07); native: no matched edit]: The payload uses different schema dialects.',
  );
});
