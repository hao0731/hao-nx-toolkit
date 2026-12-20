"""Small CLI projections. Never persist inline diffs or use these views as approval inputs."""

import subprocess
import tempfile

import worktree as wt


def evidence(state, ids, compact=False):
    """Return evidence for selected tasks without peer reports or worker state."""
    records = {}
    fields = ("attempt", "assignment", "baseSha", "candidate", "paths", "evidenceId",
              "evidence", "checkLog", "appliedSha", "failure")
    for key in ids:
        task = state["tasks"].get(key)
        wt.require(task and task["state"] == "integrated", f"expected integrated task: {key}")
        if compact:
            row = {k: task[k] for k in ("acs", "integratedSha", "evidenceId")}
            row["evidence"] = {k: task["evidence"][k] for k in ("summary", "cases", "tdd")}
            if task["attempt"] > 1:
                row["attemptCount"] = task["attempt"]
            if task.get("repairs"):
                row["repairCount"] = len(task["repairs"])
            records[key] = row
            continue
        row = {k: task[k] for k in (*fields, "acs", "integratedSha") if k in task}
        for field in ("verification", "integratedCheck"):
            check = task[field]
            row[field] = {k: check[k] for k in ("stage", "sha", "tree", "status", "commands") if k in check}
        for group in ("history", "repairs"):
            if task.get(group):
                row[group] = [{k: r[k] for k in fields if k in r} for r in task[group]]
        records[key] = row
    return {"runId": state["runId"], "revision": state["revision"], "tasks": records}


def review_index(state):
    """Expose frozen receipts and evidence selectors without peer reports or worker histories."""
    wt.require(state["phase"] == "reviewing", "expected frozen review")
    pair = state["rounds"][-1]
    sha, previous = pair["reviewSha"], pair["previousReviewSha"]
    check = pair["finalCheck"]
    wt.require(sha == check["sha"] == state["verifiedHead"] == wt.head(state["root"])
               and check["status"] == "pass", "frozen HEAD or check mismatch")
    view = {
        "round": pair["round"], "baseSha": state.get("reviewBaseSha", state["baseSha"]),
        "reviewSha": sha, "previousReviewSha": previous, "tasks": list(state["tasks"]),
        "commands": check["commands"], "acceptance": check.get("acceptance", {}),
    }
    if "acceptanceNotApplicable" in state:
        view["acceptanceNotApplicable"] = state["acceptanceNotApplicable"]
    if previous:
        commits = set(wt.git(state["root"], "rev-list", previous + ".." + sha, "--").splitlines())
        view["newTasks"] = [k for k, t in state["tasks"].items() if t["integratedSha"] in commits]
    return view


def implementation(state):
    """A read-only boundary. Only a later advance can authorize new workers."""
    keys = ("runId", "revision", "phase", "original", "root", "targetBranch", "branch", "protected",
            "protectedDirty", "contract", "baseSha", "verifiedHead", "mode", "limit", "checkpointEvery",
            "mainSessionId", "maxAttempts", "maxReviewRounds", "planRevision", "autoCheckpoint",
            "retained", "reviewBaseSha", "reviewSources", "acceptanceNotApplicable")
    view = {k: state[k] for k in keys if k in state}
    view["completed"] = {k: t["integratedSha"] for k, t in state["tasks"].items() if t["state"] == "integrated"}
    view["pending"] = [k for k, t in state["tasks"].items() if t["state"] == "pending"]
    if state["environment"].get("acceptance"):
        view["acceptance"] = list(state["environment"]["acceptance"])
    return view


def checkpoint(state, out):
    """Project the pinned snapshot on demand. A ticket does not prove host inactivity."""
    keys = (
        "runId", "revision", "phase", "original", "root", "targetBranch", "branch", "protected",
        "protectedDirty", "contract", "baseSha", "expectedHead", "verifiedHead", "mode", "limit",
        "mainSessionId", "maxAttempts", "retained", "reviewSources",
    )
    view = {k: state[k] for k in keys if k in state}
    view.update({k: out[k] for k in ("review", "reviewBaseSha", "reviewBudget")})
    view["completed"] = {
        key: {k: task[k] for k in ("acs", "integratedSha", "evidenceId", "sessionId")}
        for key, task in state["tasks"].items()
    }
    check = state["rounds"][-1]["finalCheck"]
    view["finalCheck"] = {k: check[k] for k in ("sha", "status")}
    if len(state["rounds"]) > 1:
        view["previousReview"] = {
            role: {k: report[k] for k in ("sessionId", "verdict", "blockers") if k in report}
            for role, report in state["rounds"][-2]["reports"].items()
        }
    return view


def compact(out, command):
    """Keep actionable state, all failure guidance and unresolved assignments."""
    if command == "advance" and out.get("retained"):
        # Keep paths here. Inspection and retry commands remain available in status.
        out.pop("cleanup", None)
    if command not in ("start", "status"):
        for key in ("runId", "root", "modeDecision"):
            out.pop(key, None)
    if out["phase"] == "executing":
        if out["expectedHead"] == out["verifiedHead"]:
            del out["verifiedHead"]
        if not out.get("reviewSources"):
            del out["reviewBaseSha"]
        if out.get("review", {}).get("status") == "invalidated":
            out["review"] = {k: out["review"][k] for k in ("round", "status")}
        if command == "advance" and not out.get("blockReason") and not out["blockers"]:
            out.pop("reviewBudget")
    issued = {job["assignment"] for job in out["launch"]}
    out["pendingAssignments"] = [
        p for p in out["pendingAssignments"] if p["assignment"] not in issued
    ]
    if command == "advance" and out["phase"] == "executing" and not out["blockers"]:
        # Old tickets are reminders only. Recovery can retrieve the path from status.
        for pending in out["pendingAssignments"]:
            pending.pop("packetRef", None)
    if "receipts" in out:
        # Successful reports are represented by needsAcceptance. Keep intermediate
        # commit SHAs for batched accepts and any unresolved receipt in full.
        receipts = {}
        for key, receipt in out["receipts"].items():
            if receipt["status"] != "completed":
                receipts[key] = receipt
            elif "integratedSha" in receipt:
                receipts[key] = {"integratedSha": receipt["integratedSha"]}
        # A single successful integration already has its authoritative SHA at the top level.
        if list(receipts.values()) == [{"integratedSha": out["expectedHead"]}]:
            receipts.clear()
        out["receipts"] = receipts
    for key in ("receipts", "pendingAssignments", "retained", "blockers", "changed", "needsAcceptance", "launch"):
        if not out.get(key):
            out.pop(key, None)
    return out


def inspect_reports(out, state, assignments):
    """Show only new report candidates. Fall back to manual inspection without losing tickets."""
    remaining = 32768
    for item in out["needsAcceptance"]:
        if item["assignment"] not in assignments:
            continue
        task = state["tasks"][item["id"]]
        item["checks"] = task["evidence"].get("managedChecks", {}).get("steps", [])
        item["diffRequired"] = "inspect the full baseSha..candidate diff in the worker"
        if not remaining:
            continue
        try:
            # A changed checkout must never change which pair the operator sees.
            with tempfile.TemporaryFile() as buf:
                subprocess.run(
                    ["git", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames",
                     task["baseSha"], item["candidate"], "--"],
                    cwd=task["worker"]["root"], stdout=buf, check=True, pass_fds=wt.child_fds.get(),
                )
                buf.seek(0)
                patch = buf.read(remaining + 1)
            if not patch or len(patch) > remaining or b"\nBinary files " in patch:
                continue
            item["diff"] = patch.decode("utf-8")
            del item["diffRequired"]
            remaining -= len(patch)
        except (UnicodeDecodeError, OSError, subprocess.SubprocessError):
            continue
