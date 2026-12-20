"""The single-writer Git transaction and recoverable verification checkpoints."""

import os
import subprocess
from pathlib import Path
from uuid import uuid4

import checks
import cleanup
import discovery
import environment
import reviewers
import scheduler
import worktree as wt
from state import digest, settle
from worktree import git, head, require


def validate_target(state, sha):
    wt.validate(state["root"], state["branch"], sha, state["original"])


def inspect_candidate(store, state, task):
    worker = task["worker"]
    root = Path(worker["root"])
    wt.validate(
        root, None if state["mode"] == "parallel" else state["branch"], task["baseSha"], state["original"]
    )
    return wt.snapshot(root, task["writes"], store.path)


def report(store, state, task, event):
    require(task["state"] == "running", "report requires a running assignment")
    require(event["writerStopped"] is True, "writer has not stopped")
    evidence = event.get("evidence")
    require(
        isinstance(evidence, dict)
        and isinstance(evidence.get("summary"), str)
        and evidence["summary"].strip()
        and event["result"] in ("READY", "BLOCKED"),
        "missing report",
    )
    if event["result"] == "READY":
        require(
            isinstance(evidence.get("cases"), list)
            and evidence["cases"]
            and all(
                isinstance(case, (str, dict)) and (case.strip() if isinstance(case, str) else case)
                for case in evidence["cases"]
            )
            and isinstance(evidence.get("tdd"), (str, dict))
            and (evidence["tdd"].strip() if isinstance(evidence["tdd"], str) else evidence["tdd"]),
            "missing TDD or case evidence",
        )
        require("managedChecks" not in evidence, "managedChecks is controller-owned")
        managed = checks.require_current_pass(task, state["environment"])
        if managed:
            evidence = dict(evidence, managedChecks=managed)
    scheduler.bind(state, task, event["sessionId"])
    task["worker"]["phase"] = "quiescent"
    task.update(evidence=evidence, state="ready" if event["result"] == "READY" else "failed")
    if task["state"] == "ready":
        task["reportRequest"] = event["requestId"]
        verify(store, state, task)
    else:
        settle(state, event["requestId"])
        store.save(state, "reported", task)


def verify(store, state, task):
    require(task["state"] in ("ready", "verifying"), "not ready for verification")
    tree, names = inspect_candidate(store, state, task)
    discovery.validate(task["worker"]["root"], tree, names, task["evidence"].get("discoveryNotes", {}))
    snapshot = {
        "assignment": task["assignment"],
        "baseSha": task["baseSha"],
        "tree": tree,
        "paths": names,
        "evidence": digest(task["evidence"]),
        "plan": digest(state["environment"]),
    }
    require(
        task.get("verificationInput", snapshot) == snapshot,
        "candidate or evidence changed since report, inspect and request rework",
    )
    worker = task["worker"]
    environment.confirm_stopped(worker)
    task.update(state="verifying", verificationInput=snapshot)
    store.save(state, "checking_candidate", task)
    changed_inputs = environment.fingerprint(Path(worker["root"])) != worker["baseline"]["fingerprint"]
    if changed_inputs:
        require(
            state["integration"]["managed"] and state["environment"].get("rebuild"),
            "dependency change requires isolated integration and an approved rebuild",
        )
    check = environment.run(
        worker, state["environment"], "candidate", task["id"], dirty=True, setup=changed_inputs
    )
    require(inspect_candidate(store, state, task) == (tree, names), "checks changed candidate")
    check["tree"] = tree
    task.update(
        candidate=tree, paths=names, verification=check, evidenceId=digest([check, task["evidence"]])
    )
    settle(state, task.pop("reportRequest"), candidate=tree, evidenceId=task["evidenceId"])
    store.save(state, "candidate_verified", task)


def accept(store, state, task, event):
    require(state.get("repair", task["id"]) == task["id"], "repair must finish first")
    require(
        task["state"] == "verifying"
        and task.get("candidate")
        and task["candidate"] == event["candidate"]
        and task["evidenceId"] == event["evidenceId"]
        and event["expectedHead"] == state["expectedHead"]
        and event["message"].strip(),
        "approval does not match the verified candidate",
    )
    root, worker = state["root"], task["worker"]["root"]
    validate_target(state, state["expectedHead"])
    if state["mode"] == "parallel":
        wt.clean(root)
        try:
            wt.compatible(root, task["baseSha"], state["expectedHead"], task)
        except ValueError:
            task["state"] = "stale"
            settle(
                state,
                event["requestId"],
                "rejected",
                error="stale input or output, re-evaluate the increment",
            )
            store.save(state, "stale", task)
            raise
        wt.collisions(root, task["paths"])
    require(
        inspect_candidate(store, state, task) == (task["candidate"], task["paths"]),
        "content changed after verification",
    )
    state.update(
        phase="integrating",
        operation={
            "id": task["id"],
            "before": state["expectedHead"],
            "message": event["message"],
            "requestId": event["requestId"],
        },
    )
    task.update(state="committing")
    store.save(state, "commit_intent", task)
    git(worker, "--literal-pathspecs", "add", "--", *task["paths"])
    require(git(worker, "write-tree") == task["candidate"], "unexpected staged content")
    git(worker, "commit", "-m", event["message"], env=environment.variables(task["worker"]))
    reconcile(store, state)


def reconcile(store, state, retry_git=False):
    """Never retry a Git mutation whose outcome is ambiguous."""
    op = state["operation"]
    task = state["tasks"][op["id"]]
    worker, root, before = task["worker"], state["root"], op["before"]
    path = worker["root"]
    commit = head(path)
    branch = None if state["mode"] == "parallel" else state["branch"]
    wt.validate(path, branch, commit, state["original"])
    if retry_git and task["state"] == "committing" and commit == task["baseSha"]:
        validate_target(state, before)
        if path != root:
            wt.clean(root)
        index = git(path, "write-tree")
        if index == git(path, "rev-parse", "HEAD^{tree}"):
            require(
                inspect_candidate(store, state, task) == (task["candidate"], task["paths"]),
                "candidate changed before commit retry",
            )
            git(path, "--literal-pathspecs", "add", "--", *task["paths"])
        require(git(path, "write-tree") == task["candidate"], "staged tree changed")
        git(path, "diff", "--quiet", "--")
        git(path, "commit", "-m", op["message"], env=environment.variables(worker))
        commit = head(path)
    if task["state"] in ("committing", "integrating"):
        wt.prove_commit(path, task["baseSha"], commit, task["candidate"])
        require(commit == task.get("commitSha", commit), "worker commit changed")
        task.update(commitSha=commit)
        if task["state"] == "committing" or (retry_git and head(root) == before):
            task["state"] = "integrating"
            store.save(state, "apply_intent", task)
            if state["mode"] == "parallel":
                wt.integrate(
                    root, state["branch"], path, task, before, environment.variables(state["integration"])
                )
        result = head(root)
        validate_target(state, result)
        wt.prove_apply(root, before, result, task)
        state["expectedHead"] = result
        task.update(state="applied", appliedSha=result)
        store.save(state, "applied", task)
    require(task["state"] == "applied", "no integration to verify")
    result = task["appliedSha"]
    validate_target(state, result)
    wt.prove_apply(root, before, result, task)
    target = state["integration"]
    setup = environment.fingerprint(Path(root)) != target["baseline"]["fingerprint"]
    require(
        not setup or (target["managed"] and state["environment"].get("rebuild")),
        "unapproved dependency change",
    )
    environment.confirm_stopped(target)
    # A later attempt invalidates a prior failure, even if interrupted before the next command.
    if op.pop("failure", None):
        store.save(state, "rechecking", task)
    try:
        check = environment.run(target, state["environment"], "integrated", task["id"],
                                setup=setup, base_sha=state["verifiedHead"])
    except environment.CommandFailure as exc:
        op["failure"] = {"sha": result, **exc.details}
        store.save(state, "integration_check_failed", task)
        raise
    validate_target(state, result)
    if setup:
        target["baseline"] = check
    task.update(state="integrated", integratedSha=result, integratedCheck=check)
    state.update(verifiedHead=result, phase="executing")
    settle(state, op["requestId"], integratedSha=result)
    del state["operation"]
    state.pop("repair", None)
    for earlier in task.get("repairs", []):
        earlier.update(integratedSha=result, integratedCheck=check, state="integrated")
    store.save(state, "verified", task)
    retire_workers(store, state, task)


def retire_workers(store, state, task, retry=False):
    for attempt in [task, *task.get("repairs", [])]:
        worker = attempt["worker"]
        if worker["root"] != state["root"] and (worker["phase"] != "retained" or retry):
            retire(store, state, attempt)


def archive_allowed(state):
    """Never adopt an existing handoff directory or a prior occupant's files."""
    worker = state["integration"]
    folder = Path(worker["root"]) / ".handoff"
    known = worker.get("reviewHandoffs", {})
    if not worker["managed"]:
        return False
    if not known:
        return not os.path.lexists(folder)
    return (folder.is_dir() and not folder.is_symlink()
            and cleanup.identity(folder, folder.lstat()) == known[".handoff"]
            and all(".handoff/" + path.name in known for path in folder.iterdir()))


def pin_handoffs(state, paths):
    """Main explicitly claims newly created, accepted records before remediation."""
    pair, worker = state["rounds"][-1], state["integration"]
    require(pair.get("archiveAllowed") and isinstance(paths, dict) and paths
            and paths.keys() <= pair["reports"].keys(), "archiveHandoffs requires eligible reviewer paths")
    validate_target(state, pair["reviewSha"])
    require(wt.checkout_identity(state["root"]) == worker["identity"], "integration checkout changed")
    known = worker.setdefault("reviewHandoffs", {})
    for role, supplied in paths.items():
        report = pair["reports"][role]
        path = wt.handoff_path(state["root"], report["sessionId"], role, pair["round"])
        require(wt.valid_handoff(path, supplied) and path.stat().st_nlink == 1, "invalid archive handoff")
        folder = cleanup.identity(path.parent, path.parent.lstat())
        require(known.setdefault(".handoff", folder) == folder, "handoff directory changed")
        identity = cleanup.identity(path, path.lstat())
        header, _, body = path.read_text(encoding="utf8").partition("\n\n")
        fields = {}
        for line in header.splitlines():
            key, sep, value = line.partition(": ")
            require(sep and key not in fields and value.strip(), "invalid handoff header")
            fields[key] = value
        expected = dict(status="accepted", subagent_id=report["sessionId"], reviewer_role=role + "-reviewer",
                        worktree=state["root"], round=str(pair["round"]), base_sha=report["baseSha"],
                        reviewed_sha=pair["reviewSha"], review_mode=report.get("mode", "full"),
                        verdict=report["verdict"], author=state.get("mainSessionId", fields.get("author")))
        require(expected["author"] and body.strip() and fields == expected
                and cleanup.identity(path, path.lstat()) == identity, "invalid or changed review handoff")
        known[".handoff/" + path.name] = identity


def retire(store, state, task=None):
    """An integrated task can release dependencies even when a local file must be retained."""
    worker = task["worker"] if task else state["integration"]
    if worker["phase"] == "removed" or (not worker["managed"] and task):
        return
    if task:
        require(
            task["state"] == "integrated"
            and task["integratedCheck"]["status"] == "pass"
            and task["integratedCheck"]["sha"] == task["integratedSha"],
            "unverified worker",
        )
        git(state["original"], "merge-base", "--is-ancestor", task["integratedSha"], state["verifiedHead"])
    else:
        require(state["phase"] in ("delivered", "done"), "integration checkout still required")
    owner = state["original"]
    path = Path(worker["root"])
    previous = worker["phase"]
    worker["phase"] = "cleanup_pending"
    store.save(state, "cleanup_pending", task)
    try:
        worker["runtimeBlocked"] = True
        cleanup.clear_runtime(worker)
        del worker["runtimeBlocked"]
        if not worker["managed"]:
            worker["phase"] = "released"
            worker.pop("reason", None)
            if worker["runtime"] in state["retained"]:
                state["retained"].remove(worker["runtime"])
            store.save(state, "runtime_released")
            return
        if previous == "cleanup_pending" and not path.exists() and not path.is_symlink():
            require(not wt.registered(owner, path), "orphaned registration")
        else:
            cleanup.remove(
                owner,
                worker,
                task["commitSha"] if task else state["verifiedHead"],
                None if task else state["branch"],
            )
        if worker.get("reviewHandoffs"):
            state["archivedHandoffs"] = [str(store.path / Path(name).name)
                                         for name in worker["reviewHandoffs"] if name != ".handoff"]
        worker["phase"] = "removed"
        worker.pop("reason", None)
        if str(path) in state["retained"]:
            state["retained"].remove(str(path))
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        worker.update(phase="retained", reason=" ".join(str(exc).split())[:240])
        retained = str(path) if worker["managed"] else worker["runtime"]
        if retained not in state["retained"]:
            state["retained"].append(retained)
        store.save(state, "retained", task, cleanup={"path": retained, "reason": worker["reason"]})
        return
    store.save(state, "removed", task)


def start_review(store, state, request):
    require(all(t["state"] == "integrated" for t in state["tasks"].values()), "unfinished increments")
    require(reviewers.rounds_used(state) < state["maxReviewRounds"], "review budget exhausted")
    validate_target(state, state["verifiedHead"])
    wt.clean(state["root"])
    environment.confirm_stopped(state["integration"])
    state.pop("finalFailure", None)
    state["finalRequest"] = request
    store.save(state, "checking_final")
    try:
        check = environment.run(state["integration"], state["environment"], "final")
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        failure = {
            "id": uuid4().hex,
            "sha": state["verifiedHead"],
            **getattr(error, "details", {"kind": "validation"}),
        }
        state["finalFailure"] = failure
        settle(state, state.pop("finalRequest"), "rejected", error=str(error), failureId=failure["id"])
        store.save(state, "final_failed")
        raise
    validate_target(state, state["verifiedHead"])
    require(environment.final_passed(state["environment"], check, state["verifiedHead"]),
            "missing final verification or acceptance receipts")
    pair = {
        "round": len(state["rounds"]) + 1,
        "reviewSha": state["verifiedHead"],
        "previousReviewSha": state["rounds"][-1]["reviewSha"] if state["rounds"] else None,
        "reports": {},
        "assignments": {role: reviewers.ticket(state) for role in reviewers.ROLES},
        "status": "collecting",
        "finalCheck": check,
    }
    state["rounds"].append(pair)
    state["phase"] = "reviewing"
    settle(state, state.pop("finalRequest"), round=pair["round"], reviewSha=pair["reviewSha"])
    store.save(state, "frozen")


def adopt_review(store, state, request, installed):
    """Upgrade a stranded pre-ticket review once. Keep historical reports byte-for-byte intact."""
    if "reviewAdoption" in state:
        require(state["reviewAdoption"]["request"] == request, "different review adoption")
        return
    require(
        state["bundleDigest"] == reviewers.PRE_TICKET_BUNDLE
        and state["phase"] == "reviewing"
        and request["expectedRevision"] == state["revision"],
        "not the expected pre-ticket review",
    )
    pair = state["rounds"][-1]
    require(
        not pair.get("assignments")
        and pair["status"] == "collecting"
        and set(pair["reports"]) < set(reviewers.ROLES)
        and request["expectedHead"] == pair["reviewSha"] == state["expectedHead"] == state["verifiedHead"],
        "stale review adoption",
    )
    validate_target(state, pair["reviewSha"])
    pair["assignments"] = {role: reviewers.ticket(state) for role in reviewers.ROLES}
    for role, report in pair["reports"].items():
        pair["assignments"][role].update(
            assignment=report.get("assignment"), status="reported", sessionId=report["sessionId"]
        )
    state["reviewAdoption"] = {"request": request, "from": state["bundleDigest"]}
    state["bundleDigest"] = installed
    store.save(state, "review_adopted")


def has_review_evidence(report):
    coverage, evidence = report.get("coverage"), report.get("evidence")
    return (
        isinstance(coverage, list) and bool(coverage)
        and all(isinstance(area, str) and area.strip() for area in coverage)
        and isinstance(evidence, str) and bool(evidence.strip())
    )


def review(store, state, event):
    pair = state["rounds"][-1]
    validate_target(state, pair["reviewSha"])
    wt.clean(state["root"])
    if event["type"] == "review_recover":
        reviewers.recover(state, pair, event)
        return
    role, session = event["role"], event["sessionId"]
    require(
        event["round"] == pair["round"]
        and event["reviewSha"] == pair["reviewSha"]
        and event["baseSha"] == state.get("reviewBaseSha", state["baseSha"]),
        "stale review",
    )
    slot = reviewers.match(state, pair, event)
    require(slot["status"] != "not_started", "confirm reviewer launch first")
    require(
        event["verdict"] in ("PASS", "BLOCKED", "CHANGES_REQUESTED")
        and has_review_evidence(event)
        and event.get("stopped") is True,
        "incomplete review",
    )
    require(event["verdict"] != "PASS" or not event.get("blockers"), "unresolved review blockers")
    require(isinstance(session, str) and session.strip(), "missing review session")
    if event.get("mode", "full") == "incremental":
        previous = state["rounds"][-2] if len(state["rounds"]) > 1 else {}
        require(
            previous and event.get("previousReviewSha") == previous["reviewSha"], "incorrect previous review"
        )
        outgoing = previous["reports"][role]["sessionId"]
        path = wt.handoff_path(state["root"], outgoing, role, previous["round"])
        require(wt.valid_handoff(path, event.get("handoff")), "unusable handoff, review in full")
    else:
        require(event.get("mode", "full") == "full", "unknown review mode")
        require("previousReviewSha" not in event and "handoff" not in event,
                "previousReviewSha and handoff require incremental review")
    slot.update(status="reported", sessionId=session, revision=state["revision"] + 1)
    pair["reports"][role] = event
    if len(pair["reports"]) == 2:
        verdicts = {r["verdict"] for r in pair["reports"].values()}
        if verdicts == {"PASS"}:
            state["phase"] = "passed"
        elif "BLOCKED" in verdicts or reviewers.rounds_used(state) >= state["maxReviewRounds"]:
            state["phase"] = "blocked"
        else:
            state["phase"] = "changes_requested"
        pair["status"] = state["phase"]
    # The caller saves the verdict, phase and request receipt together.


def finish(store, state, data):
    require(
        state["phase"] in ("passed", "delivering", "delivered") and data.get("accepted") is True,
        "require dual PASS and Main's acceptance",
    )
    pair = state["rounds"][-1]
    sha, original = pair["reviewSha"], state["original"]
    require(
        sha == state["verifiedHead"] == state["expectedHead"] == data["reviewSha"]
        and environment.final_passed(state["environment"], pair["finalCheck"], sha)
        and set(pair["reports"]) == {"policy", "goal"}
        and len({r["sessionId"] for r in pair["reports"].values()}) == 2
        and all(
            r["verdict"] == "PASS"
            and has_review_evidence(r)
            and r["reviewSha"] == sha
            and r["baseSha"] == state.get("reviewBaseSha", state["baseSha"])
            and r.get("assignment") == pair["assignments"][role]["assignment"]
            and r["sessionId"] == pair["assignments"][role]["sessionId"]
            for role, r in pair["reports"].items()
        )
        and all(t["state"] == "integrated" for t in state["tasks"].values()),
        "invalid completion",
    )
    if state["phase"] != "delivered":
        validate_target(state, sha)
        wt.clean(state["root"])
        if original != state["root"]:
            wt.clean(original, ignored=False)
            if state["phase"] == "passed" or (
                data.get("retryGit") is True and head(original) == state["baseSha"]
            ):
                wt.validate(original, state["targetBranch"], state["baseSha"])
                wt.collisions(original, wt.paths(original, state["baseSha"], sha))
                state["phase"] = "delivering"
                store.save(state, "delivery_intent")
                git(original, "merge", "--ff-only", "--no-overwrite-ignore", sha)
        wt.validate(original, state["targetBranch"], sha)
        wt.clean(original)
        state["phase"] = "delivered"
        store.save(state, "delivered")
    wt.validate(original, state["targetBranch"], sha)
    wt.clean(original)
    retire(store, state)
    release_branch(store, state)
    state["phase"] = "done"
    store.save(state, "done")


def release_branch(store, state):
    worker = state["integration"]
    if worker["phase"] != "removed" or worker.get("branchReleased"):
        return
    owner, name = state["original"], state["branch"]
    require(worker["managed"] and name == "refs/heads/ail/" + state["runId"], "unexpected temporary branch")
    short = name.removeprefix("refs/heads/")
    if git(owner, "branch", "--list", short):
        require(git(owner, "rev-parse", name) == state["verifiedHead"], "temporary branch moved")
        git(owner, "branch", "-d", short)
    worker["branchReleased"] = True
    store.save(state, "branch_released")


def retry_delivered_cleanup(store, state, root):
    """A closed run no longer owns its target. Recheck ownership without reopening delivery."""
    owner = state["original"]
    require(str(root) == owner, "retry cleanup from the original checkout")
    with store.registry():
        roots = {owner, state["root"], *state["retained"]}
        for peer in store.peers():
            require(
                not roots.intersection((peer["original"], peer["root"])), "checkout owned by another run"
            )
        current = head(owner)
        wt.validate(owner, state["targetBranch"], current)
        git(owner, "merge-base", "--is-ancestor", state["verifiedHead"], current)
        for task in state["tasks"].values():
            if task["state"] == "integrated":
                retire_workers(store, state, task, retry=True)
        if state["integration"]["phase"] in ("retained", "cleanup_pending"):
            retire(store, state)
        release_branch(store, state)
