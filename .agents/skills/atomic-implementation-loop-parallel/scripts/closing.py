"""Preserve unfinished work and give up the target only after explicit reconciliation."""

from contextlib import ExitStack
from pathlib import Path

import cleanup
import environment
import protocol
import reviewers
import scheduler
import worktree as wt
from state import digest, lock, settle
from worktree import require


def guidance(state):
    out = phase_actions(state)
    if details := cleanup.guidance(state):
        out["cleanup"] = details
        if "retry" in details:
            action = "retryCleanup" if state["phase"] == "done" else "resume"
            if action not in out["allowedActions"]:
                out["allowedActions"].append(action)
    return out


def phase_actions(state):
    phase = state["phase"]
    if phase in ("done", "cancelled"):
        return {"allowedActions": []}
    if phase in ("delivering", "delivered") or state.get("finalRequest"):
        return {"allowedActions": ["resume"]}
    tasks = list(state["tasks"].values())
    if phase == "integrating":
        task = state["tasks"][state["operation"]["id"]]
        if task["state"] != "applied":
            return {"allowedActions": ["resume"]}
        choices = ["resume", "close"]
        failure = state["operation"].get("failure", {})
        if (
            not scheduler.exhausted(state)
            and failure.get("stage") == "integrated"
            and failure["kind"] == "exit"
            and task["attempt"] < state["maxAttempts"]
        ):
            choices.append("repair")
        return {"allowedActions": choices, "blockReason": "unverified_application"}
    if phase == "reviewing":
        return reviewers.guidance(state)
    if phase == "blocked":
        reports = state["rounds"][-1]["reports"].values()
        reason = (
            "review_blocked"
            if any(r["verdict"] == "BLOCKED" for r in reports)
            else "review_budget_exhausted"
        )
        return {"allowedActions": ["close"], "blockReason": reason}
    if state.get("finalFailure"):
        failure = state["finalFailure"]
        choices = ["review", "close"]
        if (
            failure.get("stage") == "final"
            and failure["kind"] == "exit"
            and len(state.get("finalCorrections", [])) + 1 < state["maxAttempts"]
        ):
            choices.append("remediate")
        return {"allowedActions": choices, "blockReason": "final_failed"}
    if phase == "executing":
        if scheduler.exhausted(state):
            choices = ["resume", "close"]
            if any(t["state"] in ("launch_pending", "running", "verifying") for t in tasks):
                choices.insert(0, "advance")
            return {"allowedActions": choices, "blockReason": "retry_budget_exhausted"}
        if all(t["state"] == "integrated" for t in tasks):
            return {"allowedActions": ["review", "close"]}
        return {"allowedActions": ["advance", "resume", "close"]}
    return {
        "allowedActions": {
            "initializing": ["retrySetup", "abandonSetup"],
            "changes_requested": ["remediate", "close"],
            "passed": ["finish", "close"],
        }[phase]
    }


def check_writers(state, request):
    # Only the host knows whether a launch escaped, was cancelled, or never started.
    stopped = request.get("stoppedAssignments", {})
    live = {
        t["assignment"]: t for t in state["tasks"].values() if t["state"] in ("launch_pending", "running")
    }
    require(
        isinstance(stopped, dict) and set(stopped) == set(live),
        "reconcile each outstanding assignment with the host",
    )
    for ticket, task in live.items():
        session = stopped[ticket]
        if session is None:
            require(
                task["state"] == "launch_pending" and not task["sessionId"],
                "only an unlaunched ticket can omit its session",
            )
        else:
            scheduler.bind(state, task, session)


def check_git(state, request):
    owner = state["original"]
    target = state["root"]
    expected = state["expectedHead"]
    actual = expected
    if owner != target:
        # Cancellation never updates the original branch. Acknowledge its
        # observed tip explicitly if it moved while integration was isolated.
        actual = wt.head(owner)
        if actual != state["baseSha"] or "observedTargetHead" in request:
            require(request.get("observedTargetHead") == actual,
                    "target moved, inspect and acknowledge observedTargetHead to preserve both histories")
        wt.validate(owner, state["targetBranch"], actual)
    elif "observedTargetHead" in request:
        require(request["observedTargetHead"] == expected, "unexpected direct target")
    wt.validate(target, state["branch"], expected, owner)
    # Never try to complete an ambiguous commit, application or delivery from close.
    if expected != state["verifiedHead"]:
        require(request.get("unverifiedHead") == expected, "acknowledge the unverified applied HEAD")
    if state["phase"] == "integrating":
        op = state["operation"]
        task = state["tasks"][op["id"]]
        require(
            task["state"] == "applied" and expected == task["appliedSha"], "reconcile Git operation first"
        )
        wt.prove_apply(target, op["before"], expected, task)
    for t in state["tasks"].values():
        for attempt in [t, *t.get("repairs", [])]:
            worker = attempt.get("worker")
            if not worker or worker["root"] == target or worker["phase"] == "removed":
                continue
            if worker["phase"] == "planned" and not Path(worker["root"]).exists():
                continue
            wt.validate(worker["root"], None, attempt.get("commitSha", attempt["baseSha"]), owner)
    for worker in protocol.workers(state):
        if worker["managed"] and worker["phase"] not in ("removed", "planned"):
            require(
                worker.get("identity") == wt.checkout_identity(worker["root"]), "checkout ownership changed"
            )
    return actual


def close(store, state, request, root):
    require(str(root) == state["original"], "close from the original checkout")
    require(
        isinstance(request, dict)
        and request.get("preserve") is True
        and request.get("processesStopped") is True
        and isinstance(request.get("reason"), str)
        and request["reason"].strip(),
        "confirm stopped processes, preservation and reason",
    )
    signature = digest(request)
    if state["phase"] == "cancelled":
        require(state.get("closure", {}).get("digest") == signature, "different close request")
        return
    require("close" in guidance(state)["allowedActions"], "reconcile the current phase before closing")
    require(
        request["expectedRevision"] == state["revision"]
        and request["expectedHead"] == state["expectedHead"],
        "stale close request",
    )
    with ExitStack() as locks:
        workers = list(protocol.workers(state))
        for worker in workers:
            locks.enter_context(lock(store.path / (worker["id"] + ".lock")))
            environment.confirm_stopped(worker)
        check_writers(state, request)
        with store.registry():
            observed = check_git(state, request)
            retained = set(state["retained"])
            for worker in workers:
                if worker["managed"] and worker["phase"] != "removed" and Path(worker["root"]).exists():
                    retained.add(worker["root"])
            for key, receipt in state["requests"].items():
                if receipt["status"] == "in_progress":
                    settle(state, key, "cancelled")
            state["closure"] = {
                "digest": signature,
                "reason": request["reason"],
                "phase": state["phase"],
                "observedTargetHead": observed,
                "stoppedAssignments": request.get("stoppedAssignments", {}),
                "expectedHead": state["expectedHead"],
                "verifiedHead": state["verifiedHead"],
            }
            if state["phase"] == "reviewing":
                pair = state["rounds"][-1]
                require(pair["reviewSha"] == state["expectedHead"] == state["verifiedHead"], "stale review")
                state["closure"]["missingReviewers"] = reviewers.missing(pair)
                pair["status"] = "cancelled"
            state.update(phase="cancelled", retained=sorted(retained))
            state.pop("bootstrap", None)
            store.save(state, "closed")
