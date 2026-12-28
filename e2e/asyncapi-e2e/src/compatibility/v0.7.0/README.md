# Published AsyncAPI v0.7.0 reports

These files were emitted by `@hao-nx-toolkit/asyncapi@0.7.0` installed from npm
in a temporary workspace, using the versions in [versions.json](./versions.json).
The [installed replay](../../catalog.spec.ts) recreates the source contracts
and invokes Nx with each archived comparison mode.

| File            | Scenario                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------- |
| `artifact.json` | Sender changes an ID from string to integer against a saved bundle under warning policy. |
| `git.json`      | Same change against a Git baseline with default enforcement.                             |
| `new.json`      | Verified new project skipped under baseline policy.                                      |
| `review.json`   | Unsupported pattern added to a matched sender.                                           |
| `rename.json`   | Verified rename, baseline enforcement, and current workspace warning policy.             |

The archived files retain the original temporary Git commit IDs. The test
matches provenance against the newly created commits and allows explanatory
prose to differ. The current pattern review groups the two archived native
aliases under one semantic finding and retains both native edits. Other
structured fields, effective verdicts and outcomes are checked against the
archives. The test also checks that missing native evidence and a changed
policy outcome fail the comparison.
