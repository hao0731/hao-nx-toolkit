# Supported AsyncAPI payload formats

The built-in analyzer selects a schema dialect from the message payload format
in each revision. It compares payloads within one dialect in the direction of
the operation. For send operations, the baseline must accept the payloads the
current contract can send. For receive operations, the current contract must
accept the payloads the baseline could receive.

| Dialect                      | Supported `schemaFormat` values                                                                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AsyncAPI 3.0.0 Schema Object | Omitted, `application/vnd.aai.asyncapi;version=3.0.0`, `application/vnd.aai.asyncapi+json;version=3.0.0`, `application/vnd.aai.asyncapi+yaml;version=3.0.0` |
| JSON Schema Draft 07         | `application/schema+json;version=draft-07`, `application/schema+yaml;version=draft-07`                                                                      |

An omitted format has the effective media type
`application/vnd.aai.asyncapi+json;version=3.0.0`. The JSON and YAML
declarations in each row select the same dialect and use the same supported
subset. See the [AsyncAPI 3.0.0 format table](https://www.asyncapi.com/docs/reference/specification/v3.0.0#multi-format-schema-object).

Both dialects share directional checks for supported types, scalar enum and
const values, numeric and string bounds, object properties, required keys and
additional properties, homogeneous array items, and collection cardinality.
Composition is supported where the analyzer can resolve the intersection or
establish containment between branches. To compare changes to `oneOf` directly, use
object alternatives with mutually exclusive required tags. An unchanged
array with disjoint scalar alternatives can still admit a valid item when
[checking a change to another property](./asyncapi-schema.md#can-another-property-hide-a-type-change).

Containment can remain unresolved for regular expression patterns, custom
format validators, negation, conditionals, overlapping compositions, and other
keywords beyond the supported subset. An unchanged restriction does not by
itself create a review finding. Recursive references and schemas that exceed
depth, visit, or branch limits can also leave a specific use unresolved.
Other operations and provable changes still appear in the report. Valid changes
in unsupported formats, including Avro and Protobuf, and changes between
different dialects can require review. Malformed bundles and unresolved local
pointers fail validation.

In JSON, `operation`, `messageName`, and `direction` identify the affected
use. `schemaPath` is relative to the schema and is empty at its root.
`ruleId` and `message` explain a finding, and `schemaFormats.before` and
`schemaFormats.after` record the effective media type and any recognized
dialect. `analyzer` gives the name, version and dialect when a dialect-specific
analyzer was selected. A format review identifies the formats and the reason
analysis could not proceed. Text reports include the same use information,
showing the root path as `/`.

By default, an unclassified finding fails the task. With `--policy.unclassified=warn` under current policy,
an isolated unclassified finding warns and succeeds. `payloadAnalyzer=none`
uses the native diff classifications and still validates both bundles.
