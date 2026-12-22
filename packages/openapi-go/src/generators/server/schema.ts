import type { GeneratedProjectOptions } from '../generated-project';

export interface ServerGeneratorSchema extends GeneratedProjectOptions {
  framework?: 'chi' | 'std-http' | 'echo5';
  strict?: boolean;
  models?: boolean;
}
