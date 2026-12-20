import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { delimiter, isAbsolute, resolve } from 'node:path';
import { resolveWorkspacePath } from '@hao-nx-toolkit/openapi/devkit';

export const testedOapiCodegenVersion = '2.9.0';
const toolModule = 'github.com/oapi-codegen/oapi-codegen/v2';
const toolPackage = `${toolModule}/cmd/oapi-codegen`;

export interface OapiCodegenToolOptions {
  cwd: string;
  workspaceRoot?: string;
  binary?: string;
  goTool?: { moduleDirectory?: string };
  env?: NodeJS.ProcessEnv;
}

export interface OapiCodegenTool {
  source: 'binary' | 'path' | 'go-tool';
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  version?: string;
  goVersion?: string;
  identity: string;
}

function executablePath(path: string): string | undefined {
  try {
    const candidate = realpathSync(path);
    if (!statSync(candidate).isFile()) return undefined;
    accessSync(candidate, constants.X_OK);
    return candidate;
  } catch {
    return undefined;
  }
}

function findOnPath(
  name: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const basename = process.platform === 'win32' ? `${name}.exe` : name;
  for (const directory of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (!directory) continue;
    const candidate = executablePath(resolve(cwd, directory, basename));
    if (candidate) return candidate;
  }
  return undefined;
}

type ToolInvocation = Pick<OapiCodegenTool, 'command' | 'args' | 'cwd' | 'env'>;

function probe(tool: ToolInvocation, ...args: string[]): string {
  return execFileSync(tool.command, [...tool.args, ...args], {
    cwd: tool.cwd,
    env: tool.env,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  });
}

function readVersion(tool: ToolInvocation): string | undefined {
  try {
    const output = probe(tool, '-version');
    return /^v?(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)\s*$/m.exec(output)?.[1];
  } catch {
    return undefined;
  }
}

function fingerprint(...parts: unknown[]): string {
  return createHash('sha256')
    .update(JSON.stringify([process.platform, process.arch, ...parts]))
    .digest('hex');
}

interface GoModuleReference {
  Path: string;
  Version?: string;
}

interface GoModuleMetadata {
  Tool?: GoModuleReference[] | null;
  Require?: GoModuleReference[] | null;
  Replace?: { Old: GoModuleReference; New: GoModuleReference }[] | null;
}

function resolveGoTool(
  options: OapiCodegenToolOptions,
  settings: NonNullable<OapiCodegenToolOptions['goTool']>,
): OapiCodegenTool {
  const directory = settings.moduleDirectory;
  const cwd =
    directory === undefined || directory === '.'
      ? directory === '.'
        ? (options.workspaceRoot ?? options.cwd)
        : options.cwd
      : resolveWorkspacePath(
          options.workspaceRoot ?? options.cwd,
          directory,
          'goTool.moduleDirectory',
        );
  const env = {
    ...(options.env ?? process.env),
    GOENV: 'off',
    GOFLAGS: '-mod=readonly',
    GOTOOLCHAIN: 'local',
    GOWORK: 'off',
  };
  const command = findOnPath('go', cwd, env);
  if (!command) {
    throw new Error(
      'Go is required for goTool mode. Install Go 1.24 or later and add it to PATH, or configure an oapi-codegen binary.',
    );
  }

  const install = `go get -tool ${toolPackage}@v${testedOapiCodegenVersion}`;
  let mod: string;
  let sum: string;
  let goVersion: string;
  let metadata: GoModuleMetadata;
  const go = { command, args: [], cwd, env };
  try {
    mod = readFileSync(
      resolveWorkspacePath(cwd, 'go.mod', 'Go tool module'),
      'utf-8',
    );
    sum = readFileSync(
      resolveWorkspacePath(cwd, 'go.sum', 'Go tool checksum file'),
      'utf-8',
    );
    goVersion = probe(go, 'version').trim();
    metadata = JSON.parse(
      probe(go, 'mod', 'edit', '-json'),
    ) as GoModuleMetadata;
  } catch (error) {
    throw new Error(
      `Cannot read the Go tool module at "${cwd}". Ensure it has go.mod and go.sum, then run ${install} in that directory.`,
      { cause: error },
    );
  }

  if (metadata.Replace?.some(({ New }) => !New.Version)) {
    throw new Error(
      `The Go tool module at "${cwd}" uses a local replace directive. Remove local replacements or select a fixed oapi-codegen binary so Nx can identify the tool.`,
    );
  }
  const tool = metadata.Require?.find(
    (dependency) => dependency.Path === toolModule,
  );
  if (
    !tool?.Version ||
    !metadata.Tool?.some((entry) => entry.Path === toolPackage)
  ) {
    throw new Error(
      `The Go tool module at "${cwd}" must declare a pinned oapi-codegen tool. Run ${install} in that directory.`,
    );
  }

  const version = (
    metadata.Replace?.find(
      ({ Old }) =>
        Old.Path === tool.Path &&
        (!Old.Version || Old.Version === tool.Version),
    )?.New.Version ?? tool.Version
  ).replace(/^v/, '');
  const args = ['tool', toolPackage];
  return {
    command,
    args,
    cwd,
    env,
    source: 'go-tool',
    version,
    goVersion,
    identity: fingerprint(
      'go-tool',
      command,
      cwd,
      goVersion,
      version,
      mod,
      sum,
      relevantEnvironment(env),
    ),
  };
}

function relevantEnvironment(
  env: NodeJS.ProcessEnv,
): [string, string | undefined][] {
  return Object.entries(env)
    .filter(([name]) =>
      /^(?:GOOS|GOARCH|GOARM64?|GOAMD64|GOEXPERIMENT|GOROOT|GOTOOLCHAIN|GOFLAGS|GOFIPS140|GOWORK|CC|CXX|CGO_.+|OAPI_CODEGEN_.+)$/.test(
        name,
      ),
    )
    .sort(([left], [right]) => left.localeCompare(right));
}

export function resolveOapiCodegen(
  options: OapiCodegenToolOptions,
): OapiCodegenTool {
  const { cwd, binary, workspaceRoot = cwd, env = process.env } = options;
  if (options.goTool !== undefined) {
    if (binary !== undefined)
      throw new Error(
        'Select binary or goTool, since only one oapi-codegen source can be active.',
      );
    return resolveGoTool(options, options.goTool);
  }
  const source = binary === undefined ? 'path' : 'binary';
  const command =
    binary === undefined
      ? findOnPath('oapi-codegen', cwd, env)
      : binary.trim() &&
        executablePath(
          isAbsolute(binary) ? binary : resolve(workspaceRoot, binary),
        );
  if (!command) {
    throw new Error(
      `Cannot find executable oapi-codegen ${source === 'path' ? 'on PATH' : `at ${JSON.stringify(binary)}`}. Install oapi-codegen v${testedOapiCodegenVersion} on PATH, or set binary to its path.`,
    );
  }

  const invocation = { command, args: [], cwd, env };
  const version = readVersion(invocation);
  const digest = createHash('sha256')
    .update(readFileSync(command))
    .digest('hex');
  return {
    ...invocation,
    source,
    version,
    identity: fingerprint(
      source,
      command,
      version,
      digest,
      relevantEnvironment(env),
    ),
  };
}
