import { parseYamlConfig } from './yaml';

describe('parseYamlConfig', () => {
  it('parses a YAML mapping and rejects non-mapping configuration', () => {
    expect(
      parseYamlConfig('options:\n  format: json\n', 'config.yaml'),
    ).toEqual({
      options: { format: 'json' },
    });
    expect(() => parseYamlConfig('- unsupported\n', 'config.yaml')).toThrow(
      'config.yaml must contain a YAML mapping',
    );
  });

  it('reports duplicate keys instead of accepting an ambiguous configuration', () => {
    expect(() =>
      parseYamlConfig('format: json\nformat: yaml\n', 'config.yaml'),
    ).toThrow(/config\.yaml.*Map keys must be unique/s);
  });
});
