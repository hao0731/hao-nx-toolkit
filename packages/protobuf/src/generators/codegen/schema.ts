export interface CodegenOptions {
  contract: string;
  name: string;
  directory?: string;
  preset: 'go-grpc';
  outputDirectory?: string;
  generatedMode?: 'committed' | 'ephemeral';
}
