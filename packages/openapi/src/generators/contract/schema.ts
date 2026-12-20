export interface ContractGeneratorSchema {
  name: string;
  directory?: string;
  title?: string;
  apiVersion?: string;
  specVersion?: string;
  format?: 'yaml' | 'json';
  layout?: 'modular' | 'single';
  tags?: string;
}
