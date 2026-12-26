# Generate TypeScript with Protobuf on Windows and POSIX

Start with the [status-api contract](../packages/protobuf/README.md#create-your-first-grpc-contract). Use Node to run the JavaScript generator directly so Buf can use the same command on Windows and POSIX systems.

From the workspace root, install the generator and its matching runtime. For a pnpm workspace root, add `-w` to both commands.

```sh
pnpm add -D @bufbuild/protoc-gen-es@2.10.1
pnpm add @bufbuild/protobuf@2.10.1
```

Save the following as `status.buf.gen.yaml` in the workspace root. The path assumes the generator is installed in the root `node_modules`. If you install it elsewhere, adjust the path relative to the chosen working directory.

```yaml
version: v2
plugins:
  - local: [node, ./node_modules/@bufbuild/protoc-gen-es/bin/protoc-gen-es]
    out: generated
    opt: [target=ts]
```

Keep any extra executable arguments as separate YAML array elements. Quote a
value if YAML could interpret its punctuation. Buf sends its request on
standard input and expects the response on standard output. Wrappers should
send diagnostics to standard error.

Create the generated project and run its code generation target.

```sh
pnpm nx g @hao-nx-toolkit/protobuf:codegen --contract=status-api --name=status-ts --preset=custom --template=status.buf.gen.yaml --workingDirectory=.
pnpm nx run status-ts:codegen
```

Look for `libs/generated/protobuf/status-ts/generated/api/v1/api_pb.ts` and include it in your build. To change generation later, edit the copied `libs/generated/protobuf/status-ts/buf.gen.yaml`. With committed outputs, run `pnpm nx run status-ts:check-generated` to check for drift.
