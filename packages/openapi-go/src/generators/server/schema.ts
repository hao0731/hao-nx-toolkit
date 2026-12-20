import type { GeneratedProjectOptions } from '../generated-project';

export interface ServerGeneratorSchema extends GeneratedProjectOptions {
  framework?: 'chi' | 'std-http';
  strict?: boolean;
  models?: boolean;
}
