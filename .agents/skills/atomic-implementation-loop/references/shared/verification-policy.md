# Verification policy

Main pins the checks and independent oracles before dispatch. Follow stricter project or user requirements. Use the full suite when scope, dependency coverage or test discovery is uncertain. Writers cannot change the selection rules.

| Level | When | Required evidence |
| --- | --- | --- |
| L0 Baseline | Prepare each checkout | Setup, capability probes and healthy base on its SHA. |
| L1 Focused | Each TDD step | A relevant test on the exact working snapshot. Observe the intended failure, then success. For UI interactions exercise the action and outcome. |
| L2 Candidate | Writer stops | Independently rerun the affected module and inspect the exact candidate, its tests and contract before approval. |
| L3 Integrated | After each commit or application | Check the actual integrated SHA and affected dependents since the previous verified HEAD, including repairs. |
| L4 Final | Each review freeze | Full suite, required static checks, build and real user journeys on the delivery SHA. |
| L5 Acceptance | Before independent reviews | Check material boundaries and prior regressions with separately owned fixtures on that same SHA. |

Keep the level, resolved command, snapshot or SHA, result and test count for test runs. Zero executed tests, infrastructure errors and stale results never prove behavior. A lower level cannot discharge a later one. Repeat final and acceptance checks after fixes. Require both independent review verdicts on the verified SHA.
