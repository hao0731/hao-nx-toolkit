# AsyncAPI payload compatibility

The built-in analyzer compares matched AsyncAPI 3.0.0 message payloads in `breaking` and during verified contract renames in `check-deletions`. For a `send` operation, every current output must satisfy the baseline schema. For a `receive` operation, every baseline input must satisfy the current schema.

## Supported constraints

The analyzer compares JSON types, scalar `const` and `enum` values, numeric bounds and `multipleOf`, string lengths, and homogeneous array items, bounds and uniqueness. For objects it considers declared and required properties, property counts, and boolean or schema-valued `additionalProperties`.

Simultaneous scalar and size changes are reported per keyword. Each result accounts for the full source schema and identifies whether its values can violate the corresponding target constraint. Declared properties are reported by name even when the native diff records one change for the entire property map.

- An `allOf` intersection must be representable using supported constraints. An object key is checked against each branch’s own property map and additional property rules.
- An `anyOf` is the union of the branch values. Reordering and provably redundant branches are compatible. If coverage depends on a combination of branches beyond the supported comparisons, the change requires review.
- A supported `oneOf` uses object branches with required, mutually exclusive tag values. A discriminator name or an optional tag cannot establish that exactly one branch accepts a value.

When checking whether a source object can contain a changed property, the
analyzer can establish that a required sibling array has valid items when
its `oneOf` branches have disjoint scalar types and meet the array bounds.
If the sibling can be omitted or the array can be empty, an item value is
unnecessary. Object size constraints can force an otherwise optional
property to be present. A necessary sibling that remains unresolved can
still prevent proof of a break.

Changes involving `pattern`, `format`, `not`, `if`, `then`, or `else` can require review when the analyzer cannot establish their effect on containment. A description edit with unchanged pattern and format restrictions produces no additional review. Recursive references, unsupported interactions, and exceeded traversal or composition limits can also prevent a proof. The analyzer reports these cases for review and retains proven findings on unaffected paths.

A validated self-contained saved baseline can preserve recursive local
references. A recursion that prevents proof yields
`payload-schema-recursive` on the affected use. Source bundling with
`@asyncapi/bundler@1.1.1` can reject circular references during input
preparation, before semantic analysis can run.

A valid `$id` without an effect on references does not introduce a
validation constraint. The analyzer can retain type and constraint findings
for schemas with identifiers, including identifier-only edits that leave
validation unchanged. A reference elsewhere in the payload can keep its
original target when the known URI components rule out a match to an edited
identifier. URI comparison treats an empty fragment as equivalent to no
fragment and normalizes escapes for unreserved characters. The analyzer inspects
local pointer aliases and nested schema targets in the original bundle. It
compares the effective resource at each reference hop, including when the
parser expands both revisions to the same schema. It can compare normalized
relative paths even when the document URI is unknown. When an identifier edit
can redirect a reference, the Draft 07 comparison can evaluate targets named
by URI within the supplied schema. The change requires review if the analyzer
cannot establish the targets, including when it reaches the reference
traversal limit. Invalid references still fail input validation.

## Partial overrides

An explicit override applies to the paths it covers for the affected operation. The analyzer can still prove an incompatibility outside those paths for scalar enums, type unions, required properties, supported `anyOf` or `oneOf` branches, and distinguishable message selections. For replacements at the same selection slot or referenced schema path, addition and removal overrides cover their respective members. The analyzer still checks for an independent incompatibility in the operation direction, including the reverse direction for replies. An uncovered change that cannot be proved compatible or incompatible remains subject to the review policy.

## Reading a review finding

The JSON report identifies the affected use with `operation`, `messageName`, and `direction`. The `schemaPath` is a JSON Pointer relative to the matched payload. An empty pointer refers to the entire payload. The `message` explains why the analyzer could not establish compatibility. The text report includes the same context for reading findings in CI.

A valid unresolved comparison has severity `review-required`. It fails by default and warns when `unclassified=warn`. Invalid input, such as a bundle containing an unresolved local pointer, fails validation before semantic comparison.
