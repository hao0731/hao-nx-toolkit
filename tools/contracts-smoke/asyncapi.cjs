const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Parser } = require('@asyncapi/parser');
const bundle = require('@asyncapi/bundler');

async function main() {
  const fixture = path.join(__dirname, 'asyncapi', 'asyncapi.yaml');
  const parser = new Parser();
  const original = fs.readFileSync(fixture, 'utf8');
  const invalid = await parser.parse(
    original.replace('action: send', 'action: publish'),
    { source: fixture },
  );
  assert.equal(invalid.document, undefined);
  assert.ok(invalid.diagnostics.some(({ path }) => path.includes('action')));
  const parsed = await parser.parse(original, { source: fixture });
  assert.ok(parsed.document, JSON.stringify(parsed.diagnostics));
  const bundled = await bundle(fixture);
  const output = bundled.yml();
  assert.ok(output);
  const bundledParsed = await parser.parse(output);
  assert.ok(bundledParsed.document, JSON.stringify(bundledParsed.diagnostics));
  assert.doesNotMatch(output, /\.\/order\.json/);
  const messages = bundledParsed.document.allMessages().all();
  assert.ok(
    messages.some(
      (message) => message.payload().properties().orderId.type() === 'string',
    ),
  );
  fs.writeFileSync(process.argv[2], output);
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
