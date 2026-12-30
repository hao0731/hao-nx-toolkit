# AsyncAPI payload compatibility

The built-in analyzer compares matched AsyncAPI 3.0.0 message payloads in `breaking` and during verified contract renames in `check-deletions`. For a `send` operation, every current output must satisfy the baseline schema. For a `receive` operation, every baseline input must satisfy the current schema.

## Supported constraints

The analyzer compares JSON types, scalar `const` and `enum` values, numeric bounds and `multipleOf`, string lengths, and homogeneous array items, bounds and uniqueness. For objects it considers declared and required properties, property counts, and boolean or schema-valued `additionalProperties`.

Simultaneous scalar and size changes are reported per keyword. Each result accounts for the full source schema and identifies whether its values can violate the corresponding target constraint. Declared properties are reported by name even when the native diff records one change for the entire property map.

- An `allOf` intersection must be representable using supported constraints. An object key is checked against each branch’s own property map and additional property rules.
- An `anyOf` is the union of the branch values. Reordering and provably redundant branches are compatible. If coverage depends on a combination of branches beyond the supported comparisons, the change requires review.
- To compare changes to a `oneOf` directly, use object branches with required, mutually exclusive tag values. A discriminator name or an optional tag alone cannot establish that exactly one branch accepts a value.

## Can another property hide a type change?

Suppose `code` changes from a string to an integer and a required `list`
must contain at least one item. If each item must match exactly one of
`string` or `integer`, then `["hello"]` satisfies the list in both versions.
That is enough to show the break at `/properties/code/type` without
comparing every possible list. See the [complete payload](./releases/0.9.0.md#check-a-payload-with-required-fields).

An optional list can be omitted and a list with `minItems: 0` can be empty
unless other constraints prevent it. For example, `minProperties: 2` forces
both properties to exist in a closed object with only `code` and `list`.
If a required list needs a nonempty value and both `oneOf` branches accept
exactly the same strings, no item matches exactly one branch. The type
change alone cannot demonstrate a break in that case.

## When does a schema change need review?

Changes involving `pattern`, `format`, `not`, `if`, `then`, or `else` can require review when the analyzer cannot establish their effect on containment. A description edit with unchanged pattern and format restrictions produces no additional review. Recursive references, unsupported interactions, and exceeded traversal or composition limits can also prevent a proof. The analyzer reports these cases for review and retains proven findings on unaffected paths.

A validated self-contained saved baseline can preserve recursive local
references. A recursion that prevents proof yields
`payload-schema-recursive` on the affected use. Source bundling with
`@asyncapi/bundler@1.1.1` can reject circular references during input
preparation, before semantic analysis can run.

### Can I keep the `$id` required by my linter?

Yes. Keep valid identifiers on the root schema and its subschemas. For
example, changing `code` from `integer` to `number` still widens the input
accepted by a receiver. Adding, removing or renaming an identifier is
semantically compatible when it leaves validation unchanged.

Check references before renaming an identifier. Changing a base URI can
redirect a relative `$ref` inside that schema, and a reference elsewhere
can use the identifier to select it. The Draft 07 comparison can check
targets named in the supplied schema. If a target might change and the
effect is unclear, expect a review. An unresolved local JSON Pointer in
a saved bundle fails input validation.

## Partial overrides

An explicit override applies to the paths it covers for the affected operation. The analyzer can still prove an incompatibility outside those paths for scalar enums, type unions, required properties, supported `anyOf` or `oneOf` branches, and distinguishable message selections. For replacements at the same selection slot or referenced schema path, addition and removal overrides cover their respective members. The analyzer still checks for an independent incompatibility in the operation direction, including the reverse direction for replies. An uncovered change that cannot be proved compatible or incompatible remains subject to the review policy.

## Reading a review finding

The JSON report identifies the affected use with `operation`, `messageName`, and `direction`. The `schemaPath` is a JSON Pointer relative to the matched payload. An empty pointer refers to the entire payload. The `message` explains why the analyzer could not establish compatibility. The text report includes the same context for reading findings in CI.

If the native diff already identifies a break, an unresolved semantic result alone does not remove it. An unclassified content finding has severity `review-required` and fails by default. Set `policy.unclassified=warn` to allow that finding to warn. Check the [decision table](../packages/asyncapi/README.md#message-and-operation-compatibility) for conflicts, overrides and other outcomes.
