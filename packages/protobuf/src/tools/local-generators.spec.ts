import { execFileSync } from 'node:child_process';
import { checkLocalGenerator } from './local-generators';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

it.each([
  ['protoc-gen-go', 'protoc-gen-go.exe v1.36.11\r\n'],
  ['protoc-gen-go-grpc', 'protoc-gen-go-grpc.exe 1.6.1'],
  ['protoc-gen-go-grpc', 'protoc-gen-go-grpc 1.6.1'],
  ['protoc', 'libprotoc 35.1'],
])('accepts the pinned %s version banner %s', (program, output) => {
  vi.mocked(execFileSync).mockReturnValueOnce(output);
  expect(() =>
    checkLocalGenerator(program, program + '.exe', '.'),
  ).not.toThrow();
});

it.each([
  'protoc-gen-go.exe v1.36.10',
  'another-tool.exe v1.36.11',
  'protoc-gen-go.exe v1.36.11-extra',
])('rejects an unexpected plugin banner %s', (output) => {
  vi.mocked(execFileSync).mockReturnValueOnce(output);
  expect(() =>
    checkLocalGenerator('protoc-gen-go', 'protoc-gen-go.exe', '.'),
  ).toThrow(/Expected protoc-gen-go 1\.36\.11/);
});
