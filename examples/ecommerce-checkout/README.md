# Checkout with generated contracts

The Go order service reserves stock over gRPC. On success it records the order and writes an `OrderCreated` event to a UTF-8 JSONL file through the generated Go Publisher interface. The Java fulfillment service reads the closed file with the generated Java model and writes shipment tasks. Each case starts with five units of `SKU-42` and an empty set of records.

## Run the checkout example

Use Node.js 24, npm, Go 1.26.2 and JDK 21. Put `protoc` 35.1 and
`protoc-gen-grpc-java` 1.81.0 on `PATH`. The script installs the Go generators
in its temporary workspace. The first run downloads npm, Go and Maven dependencies.

[Prepare the example packages](../README.md#prepare-the-example-packages),
then run this command in the same shell.

```bash
bash examples/ecommerce-checkout/run.sh "$artifacts/hao-nx-toolkit-asyncapi-${toolkit_version}.tgz" "$artifacts/hao-nx-toolkit-protobuf-${toolkit_version}.tgz"
```

The script creates and cleans an isolated Nx 24.0.0 workspace. Set `TOOLKIT_E2E_NX_VERSION` to try a different supported Nx version. Set `TOOLKIT_CHECKOUT_KEEP_WORKSPACE=1` to retain it for inspection. In that workspace, rerun `npm exec -- nx run checkout-e2e:e2e` with the printed workspace's `tool-bin` directory on `PATH`. Remove the temporary workspace when finished.

## Expected results

| Case | Request                 | gRPC result         | Stock | Reservations / orders / events / shipments |
| ---- | ----------------------- | ------------------- | ----- | ------------------------------------------ |
| EC01 | ORD-1001, 2 units       | OK, RES-1001        | 5 → 3 | 1 / 1 / 1 / 1                              |
| EC02 | ORD-1002, 6 units       | FAILED_PRECONDITION | 5 → 5 | 0 / 0 / 0 / 0                              |
| EC03 | ORD-1003, 0 or −1 units | INVALID_ARGUMENT    | 5 → 5 | 0 / 0 / 0 / 0                              |

An additional successful call uses ORD-2001 and RES-2099 to confirm that the returned reservation ID travels through the generated Publisher to the shipment record. `inventory evidence` lines report separate Go and Java RPC calls, each against freshly initialized stock. `checkout evidence` lines report the end-to-end run. Failures still execute the Java reader with an empty file. This example demonstrates one publication per successful test call with local, in-memory inventory state and file-based delivery.
