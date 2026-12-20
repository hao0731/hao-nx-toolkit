# Hao Nx Toolkit

Vocabulary for the workspace tools and plugins provided by this repository.

## Language

### Project Boundary

**Workspace boundary check**:
A check of project dependency boundaries across the entire workspace.

**Project boundary check**:
A check of a selected project's direct outgoing dependencies against the applicable tag-based dependency constraints. Incoming dependencies and dependencies originating from downstream projects are outside this check's scope.

### OpenAPI

**Contract project**

An Nx project that owns an OpenAPI entry document and exposes lint, bundle, and compatibility targets.

**Bundle**

A self-contained OpenAPI artifact assembled from the contract and its local references. Go generation and compatibility comparison both read this artifact.

**Baseline**

The earlier API used for compatibility comparison, either an isolated Git commit or a trusted bundle artifact.

**Generated project**

An Nx project with its own Go package and generation target that depends on one contract.

**Consumer project**

An Nx project that uses a generated Go package and can schedule its generation before build or test.
