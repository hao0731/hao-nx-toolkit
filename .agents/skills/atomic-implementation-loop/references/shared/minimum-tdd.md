# Minimum TDD rules

Include these rules in every new implementer assignment, even with a readable `tdd` skill. Retain them during session reuse.

- Before implementing each new or repaired behavior, add, adapt, or reuse a focused test through the selected public boundary. Observe failure for the intended missing behavior. Setup/import errors are not behavioral red evidence.
- Use the case outline to choose one test at a time. Implement enough to pass, observe green, and repeat. Refine cases as discoveries emerge. Do not batch all test code before implementation. Refactor with passing tests and rerun affected checks.
- Derive expected results independently from requirements or worked examples. Use meaningful assertions, suitable dependencies, controlled data/time, and observable completion signals. Avoid private-state coupling and arbitrary waits.
- Record commands, red/green results, and snapshots. Never fabricate failures, weaken assertions, or skip checks. Supplemental cases for behavior already implemented through TDD may pass immediately. Label them as additional coverage. Reuse passing tests for unchanged behavior. Documentation-only or behavior-preserving structural changes use relevant validation without artificial red/green cycles.
