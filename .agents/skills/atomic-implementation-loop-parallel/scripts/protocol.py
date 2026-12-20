"""Ordered event batches. Only persisted checkpoints own a request ID."""

import subprocess
from contextlib import ExitStack

import environment
from state import digest, lock, settle
from worktree import require


def workers(state):
    result = {}
    for task in state["tasks"].values():
        for attempt in [task, *task.get("repairs", [])]:
            if "worker" in attempt:
                worker = attempt["worker"]
                result[worker["id"]] = worker
    target = state["integration"]
    result[target["id"]] = target
    return result.values()


def checks(state):
    return [entry for worker in workers(state) if (entry := environment.active_check(worker))]


def confirm_checks(store, state, stopped):
    require(
        isinstance(stopped, list) and stopped and all(isinstance(i, str) for i in stopped),
        "expected stopped check IDs",
    )
    with ExitStack() as locks:
        selected = []
        for worker in workers(state):
            entry = environment.active_check(worker)
            if entry and entry["id"] in stopped:
                locks.enter_context(lock(store.path / (worker["id"] + ".lock")))
                locks.enter_context(environment.process_lock(worker))
                require(environment.active_check(worker) == entry, "check changed during reconciliation")
                selected.append(worker)
        require(len(selected) == len(stopped) == len(set(stopped)), "stale interrupted check")
        for worker in selected:
            environment.marker(worker).unlink()


def pending(state):
    if state["phase"] in ("done", "cancelled"):
        return []
    return [
        {k: t[k] for k in ("id", "assignment", "attempt", "sessionId", "packetRef")}
        for t in state["tasks"].values()
        if t["state"] == "launch_pending"
    ]


def affected(state, event):
    if event["type"] == "replan":
        return [c["id"] for c in event["changes"]]
    if event["type"] == "remediate":
        return [t["id"] for t in event["tasks"]]
    if "assignment" in event:
        return [k for k, t in state["tasks"].items() if t.get("assignment") == event["assignment"]]
    return []


class BatchError(ValueError):
    def __init__(self, error, state, completed, key, remaining):
        super().__init__(str(error))
        self.details = {
            "error": str(error),
            "completedIds": completed,
            "failedId": key,
            "notRunIds": [e.get("requestId") if isinstance(e, dict) else None for e in remaining],
            "revision": state["revision"],
            "pendingAssignments": pending(state),
            "action": "Inspect status before retrying",
        }
        if isinstance(error, environment.CommandFailure):
            self.details["failure"] = error.details
        if isinstance(key, str) and key in state["requests"]:
            self.details["receipt"] = state["requests"][key]


def apply_events(store, state, events, handle, admit_claims=None):
    require(isinstance(events, list), "events must be an array")
    jobs, completed = [], []
    replay = bool(events)
    for i, event in enumerate(events):
        key = event.get("requestId") if isinstance(event, dict) else None
        try:
            if i and admit_claims:
                admit_claims(state)
            require(isinstance(key, str) and key.strip(), "missing request ID")
            requests = state["requests"]
            signature = digest(event)
            if key in requests:
                request = requests[key]
                require(request["digest"] == signature, "request ID reused with different data")
                require(request["status"] != "rejected", request.get("error", "request rejected"))
                require(
                    request["status"] == "completed" or len(events) == 1,
                    "reconcile previous request before continuing batch",
                )
            else:
                replay = False
                # Pure events persist only after validation. A multi-step handler saves
                # this same receipt with its first intent and settles it at the last checkpoint.
                requests[key] = {"digest": signature, "type": event["type"], "status": "in_progress"}
                if "afterAccept" in event:
                    # Hash the original request. Resolve the predecessor again on prefix replay.
                    previous = completed[-1] if completed else None
                    receipt = requests.get(previous, {})
                    require(
                        event["type"] == "accept" and "expectedHead" not in event
                        and event["afterAccept"] == previous
                        and receipt.get("type") == "accept" and receipt["status"] == "completed"
                        and receipt.get("integratedSha"),
                        "afterAccept requires the preceding verified accept instead of expectedHead",
                    )
                    event = dict(event, expectedHead=receipt["integratedSha"])
                jobs.extend(handle(store, state, event))
                if requests[key]["status"] == "in_progress":
                    settle(state, key)
                    changed = affected(state, event)
                    if changed:
                        store.save(state, event["type"], affected=changed)
                    else:
                        store.save(state, event["type"])
            completed.append(key)
        except (
            ValueError,
            KeyError,
            TypeError,
            AttributeError,
            OSError,
            subprocess.SubprocessError,
        ) as exc:
            raise BatchError(exc, store.load(), completed, key, events[i + 1 :]) from exc
    return jobs, replay, {key: state["requests"][key] for key in completed}
