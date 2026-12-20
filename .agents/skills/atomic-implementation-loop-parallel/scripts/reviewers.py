"""Two role-bound tickets per frozen review. Only the host can attest to liveness."""

import re
from subprocess import CalledProcessError
from uuid import uuid4

from worktree import git, require

# Exact installed bundle at da2b469, before review tickets existed.
PRE_TICKET_BUNDLE = "da2c92b3bcf05373adc34d8b5c2b53937a985f476075fee128c5e81f8abd68f5"
ROLES = ("policy", "goal")
INACTIVE = ("not_started", "stopped")


def rounds_used(state):
    return state.get("priorReviewRounds", 0) + len(state["rounds"])


def same_work(state, previous):
    if previous["targetBranch"] != state["targetBranch"]:
        return False
    old, new = previous["contract"].get("workId"), state["contract"].get("workId")
    if old and new:
        return old == new
    return all(
        previous["contract"].get(k) == state["contract"].get(k) for k in ("source", "goal", "acs")
    )


def ancestor(root, base, tip):
    try:
        git(root, "merge-base", "--is-ancestor", base, tip)
        return True
    except CalledProcessError as error:
        if error.returncode != 1:
            raise ValueError(f"cannot verify review scope, restore history for {base} and {tip}") from error
        return False


def passed(run):
    pair = run["rounds"][-1] if run["rounds"] else {}
    return (
        pair.get("status") == "passed"
        and pair["reviewSha"] == run["expectedHead"]
        and all(pair["reports"][role]["verdict"] == "PASS" for role in ROLES)
    )


def inherit_review(state, history, scope):
    """Resolve closed runs under the registry lock, independent of run ID order."""
    root, head = state["original"], state["baseSha"]
    pending, covered = {}, set()
    for run in history:
        if run["phase"] == "cancelled" and run["rounds"]:
            state["priorReviewRounds"] = max(state.get("priorReviewRounds", 0), rounds_used(run))
            state["maxReviewRounds"] = min(state["maxReviewRounds"], run["maxReviewRounds"])
            require(
                rounds_used(state) < state["maxReviewRounds"], "review budget exhausted for this contract"
            )
        if passed(run):
            # A PASS on a retained, unpublished checkout cannot discharge debt on the target.
            if run.get("reviewSources") and ancestor(root, run["expectedHead"], head):
                covered.update(run["reviewSources"])
        elif run["phase"] == "cancelled" and run["baseSha"] != run["expectedHead"]:
            pending[run["runId"]] = run

    for key in covered:
        pending.pop(key, None)
    for key, run in list(pending.items()):
        if run["root"] != run["original"] and not ancestor(root, run["expectedHead"], head):
            # Normally unpublished. Even a partial fast-forward needs reconciliation.
            applied = [
                a["appliedSha"]
                for t in run["tasks"].values()
                for a in [t, *t.get("repairs", [])]
                if "appliedSha" in a
            ]
            if not any(ancestor(root, sha, head) for sha in applied):
                del pending[key]

    # Each run advanced its integration branch only by proven single-parent applications.
    # Walk adjacent ranges backwards, never jumping over an intervening user commit.
    base = head
    remaining = dict(pending)
    while remaining:
        matches = [k for k, run in remaining.items() if run["expectedHead"] == base]
        if len(matches) != 1:
            break
        earlier = remaining.pop(matches[0])["baseSha"]
        require(ancestor(root, earlier, base), "invalid review scope ancestry")
        base = earlier
    if remaining:
        ids = sorted(pending)
        message = f"ambiguous review scope at {head}, reconcile runs {ids} before start (reviewScope)"
        require(
            isinstance(scope, dict)
            and scope.get("expectedHead") == head
            and scope.get("runs") == ids
            and isinstance(scope.get("reason"), str)
            and scope["reason"].strip()
            and isinstance(scope.get("baseSha"), str)
            and re.fullmatch(r"[a-f0-9]+", scope["baseSha"])
            and len(scope["baseSha"]) == len(head),
            message,
        )
        base = scope["baseSha"]
        require(ancestor(root, base, head), "review scope must start on current history")
        for run in pending.values():
            if ancestor(root, run["baseSha"], head):
                require(ancestor(root, base, run["baseSha"]), "review scope would omit prior work")
        state["reviewScope"] = scope
    else:
        require(scope is None, "unexpected reviewScope, use the resolved review base")
    state["reviewBaseSha"] = base
    if pending:
        state["reviewSources"] = sorted(pending)
        excluded = set()
        for run in pending.values():
            excluded.update(run["sessions"])
            excluded.update(sessions(run))
            if run.get("mainSessionId"):
                excluded.add(run["mainSessionId"])
        state["priorParticipants"] = sorted(excluded)


def ticket(state):
    # A lost freeze response cannot tell us whether a launch escaped.
    return {
        "assignment": uuid4().hex,
        "revision": state["revision"] + 1,
        "status": "unknown",
        "sessionId": None,
    }


def missing(pair):
    return [role for role in ROLES if role not in pair["reports"]]


def guidance(state):
    pair = state["rounds"][-1]
    outstanding = missing(pair)
    actions = ["review_recover"]
    slots = pair.get("assignments")
    if not slots:
        if state["bundleDigest"] == PRE_TICKET_BUNDLE:
            return {"allowedActions": ["adoptReview"], "blockReason": "pre_ticket_review"}
        return {"allowedActions": [], "blockReason": "restore_pinned_review_version"}
    states = {slots[role]["status"] for role in outstanding}
    if states != {"not_started"}:
        actions.append("review_report")
    if states.issubset(INACTIVE):
        actions.append("close")
    reason = next(s for s in ("unknown", "lost", "running", "stopped", "not_started") if s in states)
    next_steps = {
        "running": "wait",
        "unknown": "check_host",
        "lost": "confirm_inactive",
        "not_started": "launch_if_available",
        "stopped": "resume_if_available",
    }
    return {
        "allowedActions": actions,
        "blockReason": "reviewer_" + reason,
        "reviewerNext": {role: next_steps[slots[role]["status"]] for role in outstanding},
        "replaceable": [
            role
            for role in outstanding
            if slots[role]["status"] == "stopped" and not slots[role].get("replaced")
        ],
    }


def sessions(state):
    for pair in state["rounds"]:
        for slot in pair.get("assignments", pair["reports"]).values():
            if slot["sessionId"]:
                yield slot["sessionId"]
            if slot.get("replacedSession"):
                yield slot["replacedSession"]


def match(state, pair, event):
    role = event["role"]
    require(role in ROLES and role not in pair["reports"], "unexpected or completed reviewer role")
    slot = pair["assignments"][role]
    require(event.get("assignment") == slot["assignment"], "stale reviewer assignment")
    session = event.get("sessionId")
    if session is not None:
        require(
            isinstance(session, str)
            and session.strip() == session
            and session
            and slot["sessionId"] in (None, session)
            and session != state.get("mainSessionId")
            and session not in state["sessions"]
            and session not in state.get("priorParticipants", ())
            and (session == slot["sessionId"] or session not in sessions(state)),
            "require a fresh independent reviewer",
        )
    return slot


def recover(state, pair, event):
    slot = match(state, pair, event)
    role, status = event["role"], event["status"]
    require(
        event["revision"] == slot["revision"]
        and event.get("round", pair["round"]) == pair["round"]
        and event.get("reviewSha", pair["reviewSha"]) == pair["reviewSha"],
        "stale reviewer observation",
    )
    require(status in (*INACTIVE, "running", "unknown", "lost"), "unknown reviewer status")
    if status in INACTIVE:
        require(event.get("hostConfirmed") is True, "require host confirmation of inactivity")
    session = event.get("sessionId") or slot["sessionId"]
    if status == "not_started":
        require(not slot.get("started") and not session, "reviewer may have started")
    replace = event.get("replace", False)
    require(type(replace) is bool, "expected boolean replace")
    if replace:
        require(status == "stopped" and not slot.get("replaced"), "confirm stop, one replacement per role")
        require(
            isinstance(event.get("reason"), str) and event["reason"].strip(), "missing replacement reason"
        )
        pair["assignments"][role] = dict(ticket(state), replaced=True, replacedSession=session)
    if status in ("running", "stopped", "lost") or session:
        slot["started"] = True
    slot.update(status=status, sessionId=session, revision=state["revision"] + 1)
    pair.setdefault("recoveries", []).append(
        {
            "role": role,
            "assignment": slot["assignment"],
            "status": status,
            "sessionId": slot["sessionId"],
            "revision": slot["revision"],
            "requestId": event["requestId"],
            "reason": event.get("reason"),
            "replacement": pair["assignments"][role]["assignment"] if replace else None,
        }
    )
