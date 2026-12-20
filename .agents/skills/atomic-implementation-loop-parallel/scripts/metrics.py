"""Measure durable transitions. No log scans, model estimates or scheduling decisions."""

import time

import ready


def record(state, event, task):
    action = event["action"]
    row = {}
    if action in ("registered", "issued", "checking_candidate", "reported", "frozen", "done"):
        row["at"] = time.time_ns() // 1_000_000
    if action in ("issued", "verified"):
        row["parallel"] = (state["mode"] == "parallel" and not state["rounds"]
                           and not state.get("finalCorrections") and not task.get("repairs"))
    if action == "issued":
        row.update(reuse=bool(task.get("reuseSessionId")), hints=task.get("discoveryCount", 0))

    # Capture timings before a repair or dependency rebuild can replace the receipt.
    receipt = None
    if action == "initialized":
        receipt = state["integration"]["baseline"]
    elif action == "issued" and task["worker"]["root"] != state["root"]:
        row["worker"] = task["worker"]["id"]
        receipt = task["worker"]["baseline"]
    elif action == "candidate_verified":
        receipt = task["verification"]
    elif action == "verified":
        receipt = task["integratedCheck"]
    elif action == "frozen":
        receipt = state["rounds"][-1]["finalCheck"]
    if receipt:
        commands = [*receipt["commands"], *receipt.get("probes", {}).values(),
                    *receipt.get("acceptance", {}).values()]
        times = [c["ms"] for c in commands if "ms" in c]
        if times:
            row.update(stage=receipt["stage"], ms=sum(times))
    if row:
        state.setdefault("measurements", {})[str(event["revision"])] = row


def summary(state):
    tasks = state["tasks"]
    producers = ready.producers(tasks.values())
    snapshots = state.get("measurements", {})
    issued = reuse = hints = candidates = 0
    workers, starts, durations, totals = set(), {}, [], {}
    previous = started = None
    elapsed = {}
    complete = bool(snapshots)
    for event in state["events"]:
        action, key = event["action"], event.get("id")
        row = snapshots.get(str(event["revision"]), {})
        if action == "registered":
            started = row.get("at")
        elif action in ("frozen", "done") and started is not None and row.get("at", -1) >= started:
            elapsed.setdefault(action, row["at"] - started)
        elif action == "verified":
            previous = key if row.get("parallel") else None
        elif action == "mode" or (action == "retained" and key == previous):
            previous = None
        elif action == "issued":
            issued += 1
            if issued == 1 and started is not None and row.get("at", -1) >= started:
                elapsed["issued"] = row["at"] - started
            complete = complete and "reuse" in row and "hints" in row
            reuse += row.get("reuse", 0)
            hints += row.get("hints", 0)
            starts[key] = row.get("at")
            task = tasks[key]
            if previous and row.get("parallel") and event["attempt"] == 1:
                scopes = ready.paths_for(task)
                if previous in ready.dependencies(task, producers) and any(
                    ready.covers(scopes, path) for path in tasks[previous]["paths"]
                ):
                    candidates += 1
            previous = None
        elif action in ("checking_candidate", "reported"):
            start = starts.pop(key, None)
            if start is not None and row.get("at", -1) >= start:
                durations.append(row["at"] - start)
        if "ms" in row and row.get("worker") not in workers:
            stage = row["stage"]
            totals[stage] = totals.get(stage, 0) + row["ms"]
            if "worker" in row:
                workers.add(row["worker"])
    return {
        "runId": state["runId"], "revision": state["revision"], "issued": issued,
        "wallMs": elapsed.get("done"), "firstIssueMs": elapsed.get("issued"),
        "firstReviewMs": elapsed.get("frozen"),
        "new": issued - reuse if complete else None, "reuse": reuse if complete else None,
        "discoveryHints": hints if complete else None, "reuseCandidates": candidates if complete else None,
        "timedReports": len(durations), "issueToReportMs": sum(durations) if durations else None,
        "commandMs": totals,
    }
