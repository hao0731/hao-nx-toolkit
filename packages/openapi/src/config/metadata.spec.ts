import { describe, expect, it } from 'vitest';
import { parseOpenApiContractMetadata } from './metadata';

describe('OpenAPI contract metadata', () => {
  it('uses the declared entry relative to the project and supplies the default Redocly config', () => {
    expect(
      parseOpenApiContractMetadata(
        {
          entry: 'existing specs\\swagger.json',
          additionalInputs: ['{projectRoot}/rules/*.js'],
        },
        'services/shipping/project.json',
      ),
    ).toEqual({
      entry: 'existing specs/swagger.json',
      redoclyConfig: 'redocly.yaml',
      additionalInputs: ['{projectRoot}/rules/*.js'],
      breaking: {},
    });
  });
});
