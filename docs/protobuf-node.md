# Generate TypeScript with Protobuf on Windows

Buf can start the JavaScript entrypoint with Node from a custom template.
The example uses Node directly and has been verified on macOS. Windows
verification is pending the CI run.

Install `@bufbuild/protoc-gen-es` as a development dependency and
`@bufbuild/protobuf` as a runtime dependency. Choose compatible versions. Set
`workingDirectory` in the generated project's `protobuf.codegen.json` to the
workspace-relative directory where the packages are installed. You can also
pass `--workingDirectory` when scaffolding the custom template. Use `.` if
the packages are installed at the workspace root.

In `buf.gen.yaml`, pass Node and the plugin script as separate arguments. The
path below assumes a local `node_modules` in the chosen working directory. If
the package manager hoists the package, use a path from the working directory
to its actual installation.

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

Run `pnpm nx run <generated-project>:codegen` and include the generated
TypeScript in your build. With committed outputs, run
`pnpm nx run <generated-project>:check-generated` to check for drift.
