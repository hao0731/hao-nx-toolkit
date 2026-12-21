export interface CodegenOptions {
  tags?: string;
  contract: string;
  name: string;
  directory?: string;
  consumer?: string;
  preset: 'go-grpc' | 'java-grpc' | 'custom';
  template?: string;
  outputDirectory?: string;
  workingDirectory?: string;
  generatedMode?: 'committed' | 'ephemeral';
}
