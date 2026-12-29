# AsyncAPI binding compatibility

The AsyncAPI plugin compares bindings from the baseline and revision bundles in
`breaking` and verified rename comparisons. Findings identify the binding path
and the affected operation, channel, and effective direction. Key schemas,
destinations, other binding options, and message payloads have separate findings.

## Statically compared bindings

| Binding                                                                                                    | Version | Scope                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Kafka message binding](https://www.asyncapi.com/docs/reference/bindings/kafka#message-binding-object)     | `0.5.0` | The `key` schema of a selected primary or reply message in a matched operation. The schema analyzer uses the same supported Schema Object rules as for an AsyncAPI payload. |
| [AMQP 0-9-1 channel binding](https://www.asyncapi.com/docs/reference/bindings/amqp#channel-binding-object) | `0.3.0` | A change between two explicitly declared, nonempty `exchange.name` values for `routingKey` channels, or between two `queue.name` values for `queue` channels.               |

For these checks, omitted `bindingVersion` and `latest` mean the versions in the
table. An omitted AMQP `is` means `routingKey`.

Kafka send operations must continue to produce keys allowed by the baseline.
Receive operations must continue to accept keys allowed by the baseline. A reply
to a `send` is checked as `receive`, and a reply to a `receive` is checked as
`send`. Reply channel and message findings use a path under the parent
operation’s reply. A key change from string to integer breaks both directions,
including when the message payload is identical. Renaming a declared AMQP
destination produces a breaking finding at that destination's name, even when
the channel address is unchanged.

An explicit override on an individual Kafka key constraint applies to its
matched path. Conditions outside the override still undergo directional
comparison. Proven breaks fail under the default enforcement policy, and
unresolved material changes require review.

## Limits

Other material binding changes on matched routes retain definitive native
breaks and otherwise require review. Examples include Kafka topic configuration,
consumer group and schema registry options, AMQP durability, virtual hosts and
delivery options, changes between destination kinds, and nonempty names that
appear or disappear. Kafka key constraints or formats outside the supported
schema analyzer's rules also require review when compatibility is unresolved.
Bindings in other versions follow the same review rule.

The plugin uses the declared channel address and selected messages and servers
of each primary or reply exchange to attribute changes. A renamed message alias
can be matched when its reference uniquely identifies the same message on both
sides. An unselected message receives no operation-scoped binding finding. The
plugin compares declarations from the bundles without consulting brokers or
registries. Runtime routing, partitioning, serialization, and deployment
defaults can require separate verification. Identical bindings
generate no binding finding.
