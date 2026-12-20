# Checkout with generated contracts

The Go order service reserves stock over gRPC. On success it records the order and writes an `OrderCreated` event to a UTF-8 JSONL file through the generated Go Publisher interface. The Java fulfillment service reads the closed file with the generated Java model and writes shipment tasks. Each case starts with five units of `SKU-42` and an empty set of records.

## Run with local tarballs

From the Toolkit root, build and pack both plugins with the existing workspace dependencies installed.

```bash
pnpm nx run-many -t build -p asyncapi,protobuf
artifacts="$(mktemp -d)"
pnpm --dir packages/asyncapi pack --out "$artifacts/asyncapi.tgz"
pnpm --dir packages/protobuf pack --out "$artifacts/protobuf.tgz"
bash examples/ecommerce-checkout/run.sh "$artifacts/asyncapi.tgz" "$artifacts/protobuf.tgz"
```

Use Node 24, npm, Go 1.26.2, JDK 21, `protoc` 35.1 and `protoc-gen-grpc-java` 1.81.0 on `PATH`. The script installs the pinned Go generators into the temporary workspace. Buf, AsyncAPI tooling and Nx 24.0.0 are installed through npm. Set `TOOLKIT_E2E_NX_VERSION` to a supported exact Nx version to run the same journey against it. Maven Wrapper 3.3.4 verifies and runs Maven 3.9.11. The POM pins the Java runtime dependencies and `java-dependencies.lock` verifies the resolved JAR bytes. Go dependency versions and checksums come from the adjacent Protobuf example. The first run can download npm, Go and Maven dependencies.

The script creates and cleans an isolated workspace. Set `TOOLKIT_CHECKOUT_KEEP_WORKSPACE=1` to retain it for inspection. In that workspace, rerun `npm exec -- nx run checkout-e2e:e2e` with the printed workspace's `tool-bin` directory on `PATH`. Remove the temporary workspace when finished.

## Expected results

| Case | Request                 | gRPC result         | Stock | Reservations / orders / events / shipments |
| ---- | ----------------------- | ------------------- | ----- | ------------------------------------------ |
| EC01 | ORD-1001, 2 units       | OK, RES-1001        | 5 → 3 | 1 / 1 / 1 / 1                              |
| EC02 | ORD-1002, 6 units       | FAILED_PRECONDITION | 5 → 5 | 0 / 0 / 0 / 0                              |
| EC03 | ORD-1003, 0 or −1 units | INVALID_ARGUMENT    | 5 → 5 | 0 / 0 / 0 / 0                              |

An additional successful call uses ORD-2001 and RES-2099 to confirm that the returned reservation ID travels through the generated Publisher to the shipment record. `inventory evidence` lines report separate Go and Java RPC calls, each against freshly initialized stock. `checkout evidence` lines report the end-to-end run. Failures still execute the Java reader with an empty file. This fixture demonstrates one publication per successful test call with local, in-memory inventory state and file-based delivery.
