# Independent AsyncAPI and Protobuf plugins

## Context

A workspace can use AsyncAPI events alongside Protobuf RPC and OpenAPI HTTP endpoints. Each protocol has its own format, generation tools, and compatibility rules. Projects may manage one protocol or use all three together.

## Decision

Ship AsyncAPI and Protobuf as independent Nx plugins within the fixed release group. Each plugin registers workspace-local tools with `init` and exposes its own package and devkit API. Explicit contract metadata and generation manifests opt projects into inference. One contract owns the bundle target. Each generated project schedules that target and owns a dedicated output directory. Consumers can connect their build and test targets to the generated project without importing plugin internals.

Run compatibility with a protocol-specific baseline and keep deletion checks independent of affected selection. AsyncAPI compares a supported subset of event contracts and marks unresolved material changes for review. Protobuf uses Buf's native breaking rules. Use self-contained artifacts when Git history lacks inputs that can be reconstructed safely.

## Consequences

The installed packages can coexist on the same Nx graph and use different target names. A shared protocol package, local example template, or consumer dependency need only be installed where it is used. Code generation stages its work before updating the output, and the graph checks for colliding output paths before cached tasks can restore them. Tool and source inputs govern reuse of cached outputs. Custom unpinned Buf commands run without codegen caching.

The first Protobuf implementation supports local generators and a single Buf v2 module. AsyncAPI supports version 3.0.0 with workspace-local document references. See the package READMEs for the supported inputs, presets, and comparison limits.
