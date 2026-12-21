const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  GO_DEFAULT_PRESET,
  GoGenerator,
  JAVA_JACKSON_PRESET,
  JavaGenerator,
} = require('@asyncapi/modelina');

async function main() {
  const [bundle, output] = process.argv.slice(2);
  const document = fs.readFileSync(bundle, 'utf8');
  const go = new GoGenerator(
    process.env.SMOKE_DEFAULT_GO === 'true'
      ? {}
      : {
          presets: [
            {
              struct: {
                field(args) {
                  const field = args.field;
                  const declaration = GO_DEFAULT_PRESET.struct.field(args);
                  if (field.propertyName === 'AdditionalProperties') {
                    return declaration + ' `json:"-"`';
                  }
                  const name =
                    field.unconstrainedPropertyName +
                    (field.required ? '' : ',omitempty');
                  return declaration + ' `json:' + JSON.stringify(name) + '`';
                },
              },
            },
          ],
        },
  );
  const java = new JavaGenerator({ presets: [JAVA_JACKSON_PRESET] });
  for (const [generator, directory, suffix] of [
    [go, 'events', '.go'],
    [java, 'java/events', '.java'],
  ]) {
    const models = await generator.generateCompleteModels(document, {
      packageName: 'events',
    });
    assert.deepEqual(models.map((model) => model.modelName).sort(), [
      'Item',
      'OrderCreated',
    ]);
    const destination = path.join(output, directory);
    fs.mkdirSync(destination, { recursive: true });
    for (const model of models) {
      fs.writeFileSync(
        path.join(destination, model.modelName + suffix),
        model.result,
      );
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
