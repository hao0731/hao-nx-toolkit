# AsyncAPI compatibility counterexamples

The `breaking` task and verified rename checks attach synthetic counterexamples to supported schema findings. For a receiver, the baseline accepts the example and the current schema rejects it. For a sender, the current schema accepts the example and the baseline rejects it.

The example represents the complete payload or header value for the operation and message in the finding. It includes required sibling fields. For example, when a receiver lowers the maximum payment amount from 10000 to 5000, an example may contain `{"id":"x","amount":5001}`. The finding identifies the operation, message, direction, rule and schema path. In JSON, `changedConstraint` gives the baseline and current values and `counterexample` contains the example. Text output prints the same evidence below the finding.

Construction covers scalar type, enum, numeric and string-length changes, and required properties in supported objects and arrays. When construction or complete-schema validation is inconclusive, `counterexampleReason` explains the omission. The existing classification, policy decision and native evidence still apply. A finding with `semanticResult: "incompatible"` can lack a validated example. A finding with `semanticResult: "unknown"` leaves the semantic comparison unresolved.
