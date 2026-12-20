# Hao Nx Toolkit

Vocabulary for the workspace tools and plugins provided by this repository.

## Language

### Project Boundary

**Workspace boundary check**:
A check of project dependency boundaries across the entire workspace.

**Project boundary check**:
A check of a selected project's direct outgoing dependencies against the applicable tag-based dependency constraints. Incoming dependencies and dependencies originating from downstream projects are outside this check's scope.

### Contracts

**Contract project**

An Nx project that owns an API or event contract. OpenAPI and AsyncAPI contracts have entry documents. A Protobuf contract has a Buf workspace with one proto3 module.

**Bundle**

A self-contained artifact assembled from a contract and its references. OpenAPI and AsyncAPI use documents. Protobuf uses a binary Buf image with imports and source information. Generation and compatibility tasks can read the artifact.

**Baseline**

The earlier API used for compatibility comparison, either an isolated Git commit or a trusted artifact.

**Generated project**

An Nx project with a generation target and a dedicated output directory. Its generation task depends on the selected contract bundle. One contract may have multiple generated projects.

**Consumer project**

An Nx project that uses generated source code and can schedule its generation before build or test.

**Generated mode**

The policy for a generated project's output. Committed output is tracked in Git and checked for drift. Ephemeral output is ignored by Git and regenerated as needed by the task graph.

**Contract inventory**

The set of projects registered for one protocol in a workspace or Git revision. A deletion check compares inventories and applies explicit renames before compatibility checks compare the surviving contracts.
