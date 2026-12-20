# Main CLI

Use [start](scheduling.md#start) from the original checkout. Keep `runId` as `RUN`. Each block below is one stdin object. Replace sample IDs, SHAs and evidence with actual values. Arrows show output excerpts.

## Advance

Run `python3 -B "$WF" advance --compact --run "$RUN" --input -`. Events run in order. Give each new event a unique `requestId`.

**Refill** with `--prepare 1` → `{"launch":[{"assignment":"TICKET","packetRef":"PATH"}]}` when eligible. [Dispatch](scheduling.md#dispatch) each ticket once.

```json
{"events":[]}
```

**Bind** a claimed writer → `{"changed":{"client":"running"}}`.

```json
{"events":[{"type":"bind","requestId":"b1","assignment":"TICKET","sessionId":"WRITER"}]}
```

**Report** READY with `--inspect` for a fresh diff → `{"expectedHead":"HEAD","needsAcceptance":[{"assignment":"TICKET","candidate":"TREE","evidenceId":"EVIDENCE"}]}`. For BLOCKED use `--compact` and summarize the blocker.

```json
{"events":[{"type":"report","requestId":"r1","assignment":"TICKET","sessionId":"WRITER","writerStopped":true,"result":"READY","evidence":{"summary":"v2 decoded","cases":["AC1 client reads v2"],"tdd":"#1 rejected v2, #2 passed"}}]}
```

**Accept** after [inspection](integration.md#accept-or-rework) → `{"changed":{"client":"integrated"},"expectedHead":"COMMIT"}`.

```json
{"events":[{"type":"accept","requestId":"a1","assignment":"TICKET","candidate":"TREE","evidenceId":"EVIDENCE","expectedHead":"HEAD","message":"feat: read v2 events"}]}
```

## Review

**Review** via `advance` → `{"review":{"round":1,"baseSha":"BASE","reviewSha":"FROZEN","assignments":{"policy":{"assignment":"POLICY"},"goal":{"assignment":"GOAL"}}}}`.

```json
{"events":[{"type":"review","requestId":"freeze1"}]}
```

**Review report** via `advance` for each [independent reviewer](integration.md#review-and-finish) → `{"review":{"missing":["goal"]}}` after policy alone.

```json
{"events":[{"type":"review_report","requestId":"p1","role":"policy","assignment":"POLICY","sessionId":"REVIEWER","round":1,"baseSha":"BASE","reviewSha":"FROZEN","stopped":true,"verdict":"PASS","coverage":["scope and TDD"],"evidence":"client diff in scope, checks #1 red and #2 green","blockers":[]}]}
```

## Resume and finish

These commands take direct inputs.

**Resume** after [status and host checks](recovery.md#resume). `python3 -B "$WF" resume --compact --run "$RUN" --input -` → e.g. `{"phase":"executing"}`.

```json
{}
```

**Finish** after `phase:"passed"` and Main approval. `python3 -B "$WF" finish --compact --run "$RUN" --input -` → `{"phase":"done","verifiedHead":"FROZEN"}`.

```json
{"accepted":true,"reviewSha":"FROZEN"}
```
