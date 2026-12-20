"""Portable workflow coordinator. JSON on stdin and stdout."""

import argparse
from contextlib import ExitStack, contextmanager
import json
import runpy
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

sys.dont_write_bytecode = True
import closing
import environment
import integration
import metrics
import protocol
import ready
import reviewers
import scheduler
import views
import worktree as wt
from checks import check_snapshot
from state import Store, atomic, bundle_digest, digest, lock, read, settle
from worktree import require

preflight = runpy.run_path(str(Path(__file__).resolve().parents[1] / "references/shared/preflight.py"))
resolve = preflight["resolve"]
Blocked = preflight["Blocked"]


def summary(state, launch=(), since=None, full=False):
    delta = [e for e in state["events"] if e["revision"] > (since or 0)]
    changed = {}
    for e in delta:
        if "id" in e:
            changed[e["id"]] = e["state"]
        changed.update(e.get("changes", {}))
    out = {
        key: state[key]
        for key in (
            "runId",
            "phase",
            "revision",
            "mode",
            "root",
            "expectedHead",
            "verifiedHead",
            "retained",
        )
    }
    out["reviewBaseSha"] = state.get("reviewBaseSha", state["baseSha"])
    if state.get("reviewSources"):
        out["reviewSources"] = state["reviewSources"]
    out.update(launch=list(launch), changed=changed, needsAcceptance=[], blockers=[])
    if "archivedHandoffs" in state:
        out["archivedHandoffs"] = state["archivedHandoffs"]
    for t in state["tasks"].values():
        if state["phase"] in ("cancelled", "done"):
            break
        if (
            state["phase"] == "executing"
            and state.get("repair", t["id"]) == t["id"]
            and t["state"] == "verifying"
            and t.get("candidate")
        ):
            out["needsAcceptance"].append(
                {k: t[k] for k in ("id", "assignment", "candidate", "paths", "evidenceId")}
            )
        if t["state"] in ("failed", "blocked", "stale"):
            out["blockers"].append([t["id"], t.get("error", t["state"])])
    out.update(closing.guidance(state))
    out["pendingAssignments"] = protocol.pending(state)
    out["planRevision"] = state["planRevision"]
    if "modeDecision" in state:
        out["modeDecision"] = state["modeDecision"]
    if state.get("finalFailure"):
        out["finalFailure"] = state["finalFailure"]
    if state.get("bootstrap"):
        out["bootstrap"] = state["bootstrap"]
    out["reviewBudget"] = {"used": reviewers.rounds_used(state), "limit": state["maxReviewRounds"]}
    if state["rounds"]:
        pair = state["rounds"][-1]
        out["review"] = {k: pair[k] for k in ("round", "status", "reviewSha", "previousReviewSha")}
        out["review"].update(
            baseSha=out["reviewBaseSha"],
            received=list(pair["reports"]),
            missing=reviewers.missing(pair),
            verdicts={role: report["verdict"] for role, report in pair["reports"].items()},
            assignments=pair.get("assignments", {}),
        )
        if state["phase"] == "changes_requested":
            if pair.get("archiveAllowed"):
                out["review"]["archiveAllowed"] = True
            out["review"]["handoffPaths"] = {
                role: str(wt.handoff_path(state["root"], report["sessionId"], role, pair["round"]))
                for role, report in pair["reports"].items()
            }
        if pair["finalCheck"].get("acceptance"):
            out["review"]["acceptance"] = list(pair["finalCheck"]["acceptance"])
        elif "acceptanceNotApplicable" in state:
            out["review"]["acceptanceNotApplicable"] = state["acceptanceNotApplicable"]
    interval = scheduler.window(state)
    if interval and interval[1]:
        out["implementationCheckpoint"] = {
            "integrated": interval[1], "next": "restore or skip, then advance with empty events and --prepare",
        }
    if full:
        out["activeChecks"] = protocol.checks(state)
        out["interruptedChecks"] = [c["id"] for c in out["activeChecks"]]
        if since is None:
            out.update(state)
            out.pop("measurements", None)
        else:
            out["events"] = delta
            out["tasks"] = {key: state["tasks"][key] for key in changed}
    return out


def retry(store, state, task, event):
    require(not scheduler.exhausted(state), "retry budget exhausted, reconcile outstanding work")
    require(
        task["state"] in ("running", "ready", "failed", "verifying", "stale", "launch_pending")
        and event.get("writerStopped") is True
        and event.get("feedback"),
        "confirm stopped writer and provide feedback",
    )
    if task["state"] in ("running", "launch_pending"):
        scheduler.bind(state, task, event["sessionId"])
    require(
        task.get("sessionId") == event.get("sessionId") and task.get("sessionId"),
        "rework must identify the current writer",
    )
    if task.get("reportRequest"):
        settle(state, task.pop("reportRequest"), "superseded")
    if task["attempt"] >= state["maxAttempts"]:
        task["state"] = "blocked"
        settle(state, event["requestId"], "rejected", error="retry budget exhausted")
        store.save(state, "budget_exhausted", task)
        raise ValueError("retry budget exhausted")
    if event.get("handoff"):
        path = wt.handoff_path(task["worker"]["root"], task["sessionId"], None, task["execution"])
        require(wt.valid_handoff(path, event["handoff"]), "invalid handoff")
        task["handoff"] = str(path)
        task.pop("reuseSessionId", None)
    else:
        require(task["state"] != "stale", "a new checkout requires the outgoing handoff")
        task.pop("handoff", None)
        task["reuseSessionId"] = task["sessionId"]
    old = {
        k: task.pop(k)
        for k in (
            "sessionId",
            "assignment",
            "checkLog",
            "evidence",
            "candidate",
            "paths",
            "evidenceId",
            "verification",
            "verificationInput",
            "error",
        )
        if k in task
    }
    old.update(attempt=task["attempt"], baseSha=task["baseSha"], root=task["worker"]["root"])
    task["history"].append(old)
    task["feedback"] = event["feedback"]
    if task["state"] == "stale":
        old["stale"] = True
        state["retained"].append(old["root"])
        task.update(state="pending")
        return []
    task["issueRequest"] = event["requestId"]
    return [scheduler.issue(store, state, task)]


def repair(store, state, event):
    task = scheduler.lookup(state, event["assignment"])
    require(
        state["phase"] == "integrating"
        and task["state"] == "applied"
        and state["operation"]["id"] == task["id"]
        and event.get("feedback")
        and task["appliedSha"] == event["expectedHead"] == state["expectedHead"],
        "only a verified Git application awaiting checks can be repaired",
    )
    require(not scheduler.exhausted(state) and task["attempt"] < state["maxAttempts"],
            "retry budget exhausted")
    failure = state["operation"].get("failure", {})
    require(
        failure.get("sha") == task["appliedSha"]
        and failure.get("stage") == "integrated"
        and failure.get("kind") == "exit",
        "repair requires a confirmed product test failure on the applied HEAD",
    )
    integration.validate_target(state, state["expectedHead"])
    wt.clean(state["root"])
    previous = {
        k: task.pop(k)
        for k in (
            "assignment",
            "sessionId",
            "checkLog",
            "commitSha",
            "appliedSha",
            "candidate",
            "evidence",
            "evidenceId",
            "verification",
            "verificationInput",
            "paths",
            "worker",
        )
    }
    previous.update(id=task["id"], attempt=task["attempt"], baseSha=task["baseSha"], failure=failure)
    task.pop("handoff", None)
    task.pop("reuseSessionId", None)
    task.setdefault("repairs", []).append(previous)
    task.update(state="preparing", baseSha=state["expectedHead"], feedback=event["feedback"])
    state.update(repair=task["id"], phase="executing")
    settle(state, state["operation"]["requestId"], "superseded", appliedSha=state["expectedHead"])
    task["issueRequest"] = event["requestId"]
    del state["operation"]
    if state["mode"] == "parallel":
        path = Path(state["root"]).parent / ("ail-" + uuid4().hex)
        task["worker"] = scheduler.worker(store, path, True, state["environment"])
        store.save(state, "repair_preparing", task)
        scheduler.bootstrap(store, state, task["worker"], task["baseSha"], task["id"])
    else:
        task["worker"] = state["integration"]
    return [scheduler.issue(store, state, task)]


def handle(store, state, event):
    kind = event["type"]
    require(not state.get("finalRequest"), "resume interrupted final checks first")
    if kind == "repair":
        return repair(store, state, event)
    if kind in ("review_report", "review_recover"):
        require(state["phase"] == "reviewing", "not collecting reviews")
        integration.review(store, state, event)
        if state["phase"] == "changes_requested":
            state["rounds"][-1]["archiveAllowed"] = integration.archive_allowed(state)
    elif kind == "remediate":
        if event.get("source") == "final":
            require("archiveHandoffs" not in event, "no review handoffs for a final correction")
            failure = state.get("finalFailure", {})
            require(
                state["phase"] == "executing"
                and failure
                and event["findings"]
                and failure.get("stage") == "final"
                and failure["kind"] == "exit"
                and event["failureId"] == failure["id"]
                and event["expectedHead"]
                == failure["sha"]
                == state["verifiedHead"]
                == state["expectedHead"],
                "require current final product failure",
            )
            integration.validate_target(state, state["verifiedHead"])
            wt.clean(state["root"])
            fixes = state.setdefault("finalCorrections", [])
            require(len(fixes) + 1 < state["maxAttempts"], "final correction budget exhausted")
            fixes.append(
                {
                    "failure": state.pop("finalFailure"),
                    "findings": event["findings"],
                    "tasks": [t["id"] for t in event["tasks"]],
                }
            )
        else:
            require(
                state["phase"] == "changes_requested"
                and event["round"] == len(state["rounds"])
                and event["findings"],
                "no current review findings",
            )
            if "archiveHandoffs" in event:
                integration.pin_handoffs(state, event["archiveHandoffs"])
            state["rounds"][-1]["status"] = "invalidated"
        scheduler.add_tasks(state, event["tasks"])
        state["planRevision"] += 1
        state["phase"] = "executing"
    else:
        require(state["phase"] == "executing", "reconcile current phase before scheduling")
        if kind == "review":
            integration.start_review(store, state, event["requestId"])
        elif kind == "replan":
            require(event["planRevision"] == state["planRevision"], "stale plan revision")
            for change in event["changes"]:
                task = state["tasks"][change["id"]]
                require(
                    task["state"] == "pending" and not change.keys() - (ready.FIELDS - {"state"}),
                    "only pending scopes and edges can change",
                )
                task.update(change)
            ready.select(scheduler.graph(state), state["limit"])
            state["planRevision"] += 1
        elif kind == "mode":
            require(
                event["mode"] in ("sequential", "hybrid", "parallel")
                and not any(t["state"] in ready.ACTIVE for t in state["tasks"].values()),
                "reconcile active writers first",
            )
            if "host" in state:
                require(event["mode"] in scheduler.allowed_modes(state["host"]), "mode exceeds host capabilities")
            state.update(
                mode=event["mode"],
                limit=1 if event["mode"] != "parallel" else scheduler.positive(event.get("limit", 3)),
            )
        else:
            task = scheduler.lookup(state, event["assignment"])
            with lock(store.path / (task["worker"]["id"] + ".lock")):
                if kind != "bind":
                    environment.confirm_stopped(task["worker"])
                if kind == "bind":
                    scheduler.bind(state, task, event["sessionId"])
                elif kind == "report":
                    integration.report(store, state, task, event)
                elif kind == "accept":
                    integration.accept(store, state, task, event)
                elif kind == "rework":
                    return retry(store, state, task, event)
                else:
                    raise ValueError("unknown event")
    return []


def resume(store, state, data, root):
    phase = state["phase"]
    if "close" in data:
        require(set(data) == {"close"}, "use close alone after reconciling checks")
        closing.close(store, state, data["close"], root)
        return []
    if "stoppedChecks" in data:
        require(phase not in ("cancelled", "done"), "inactive workflow")
        protocol.confirm_checks(store, state, data["stoppedChecks"])
    if data.get("abandonSetup") is True:
        require(not protocol.checks(state), "unconfirmed check")
        require(
            state["nextExecution"] == 1
            and phase in ("initializing", "executing")
            and data.get("processesStopped") is True,
            "only an unstarted run may be abandoned",
        )
        workers = [state["integration"]] + [t["worker"] for t in state["tasks"].values() if "worker" in t]
        state["retained"] = sorted(
            set(state["retained"]) | {w["root"] for w in workers if w["managed"] and Path(w["root"]).exists()}
        )
        state["phase"] = "cancelled"
        state.pop("bootstrap", None)
        store.save(state, "setup_abandoned")
        return []
    if phase == "done" and data.get("retryCleanup") is True:
        integration.retry_delivered_cleanup(store, state, root)
    elif state.get("finalRequest"):
        integration.start_review(store, state, state["finalRequest"])
    elif phase == "initializing":
        require(data.get("retrySetup") is True, "inspect bootstrap and confirm retrySetup")
        scheduler.initialize(store, state)
    elif phase == "integrating":
        integration.reconcile(store, state, retry_git=data.get("retryGit") is True)
    elif phase in ("delivering", "delivered"):
        integration.finish(store, state, data)
    elif phase not in ("cancelled", "done"):
        integration.validate_target(state, state["expectedHead"])
        for task in state["tasks"].values():
            worker = task.get("worker")
            if not worker:
                continue
            if task["state"] == "integrated":
                integration.retire_workers(store, state, task, retry=data.get("retryCleanup") is True)
            elif task["state"] in ("preparing", "reserved", "failed") and not task.get("assignment"):
                if data.get("releasePreparation") == task["id"]:
                    environment.confirm_stopped(worker)
                    require(
                        data.get("processesStopped") is True and not state.get("repair"),
                        "confirm setup processes stopped",
                    )
                    preserved = None
                    if worker["managed"] and Path(worker["root"]).exists():
                        state["retained"].append(worker["root"])
                        preserved = {"path": worker["root"], "reason": "released preparation, unverified checkout"}
                    task.pop("worker")
                    task.pop("error", None)
                    task["state"] = "pending"
                    if state.get("bootstrap") == worker["id"]:
                        state.pop("bootstrap")
                    store.save(state, "preparation_released", task, cleanup=preserved)
                    continue
                if data.get("retrySetup") is True:
                    require(not scheduler.exhausted(state), "retry budget exhausted")
                    require(
                        worker["phase"] != "creating" or Path(worker["root"]).exists(),
                        "partial worktree, reconcile registration first",
                    )
                    return [scheduler.prepare(store, state, task)]
            elif task["state"] in ready.ACTIVE:
                wt.validate(
                    worker["root"],
                    None if state["mode"] == "parallel" else state["branch"],
                    task["baseSha"],
                    state["original"],
                )
                if task["state"] in ("ready", "verifying") and not task.get("candidate"):
                    integration.verify(store, state, task)
    return []


def worker_check(store, state, task, after_edit):
    worker = task["worker"]
    dest = store.path / ("checks-" + task["assignment"] + ".json")
    root = Path(worker["root"])
    log = read(dest) if dest.exists() else []
    cfg = state["environment"]
    stage = environment.writer_stage(cfg)
    entry = {
        "stage": stage,
        "snapshot": check_snapshot(root),
        "checkLog": str(dest),
        "number": len(log) + 1,
        "commandDigest": environment.writer_digest(cfg, task["id"]),
        "status": "failed",
    }
    if after_edit:
        previous = log[-1]["snapshot"] if log else task["claimSnapshot"]
        require(entry["snapshot"] != previous, "no new edit visible, wait for the write or use recheckArgv")
    try:
        try:
            result = environment.run(worker, cfg, stage, task["id"], dirty=True)
        finally:
            # Check both exits. A racing edit must never count as behavioral RED.
            if check_snapshot(root) != entry["snapshot"]:
                entry["status"] = "invalidated"
                raise ValueError("snapshot changed during check, stop all writes and rerun")
        entry.update(result)
        return entry
    except environment.CommandFailure as exc:
        entry["failure"] = exc.details
        raise
    except (OSError, ValueError, subprocess.SubprocessError):
        entry["failure"] = {"kind": "validation", "summary": "environment or snapshot validation failed"}
        raise
    finally:
        atomic(dest, log + [entry])


@contextmanager
def operation(store, command, command_timeout):
    """Serialize Main across the batch. Admit queued claims only at durable boundaries."""
    path = store.path / "operation.lock"
    queue = store.path / "claim.lock"
    if command == "claim":
        # A single baseline or integration check can exceed the old 60-second wait.
        # A claimant already waiting on that check also holds the queue lock.
        budget = max(60, command_timeout)
        with lock(queue, timeout=budget), lock(path, timeout=budget) as handle, wt.inherit_lock(handle):
            yield None
        return

    with lock(store.path / "coordinator.lock"), ExitStack() as current:
        def acquire():
            owner = current.enter_context(lock(path))
            current.enter_context(wt.inherit_lock(owner))

        def admit_claims(state):
            if not any(t["state"] == "launch_pending" for t in state["tasks"].values()):
                return
            # No command or hook is in flight. A waiting claimant owns queue before
            # waiting for path. Release path first to avoid a lock-order inversion.
            current.close()
            with lock(queue, timeout=60):
                acquire()
            latest = store.load()
            if latest["revision"] != state["revision"]:
                state.clear()
                state.update(latest)

        acquire()
        yield admit_claims


def compact_activity(state, out, command):
    active = {
        key: {k: task[k] for k in ("state", "assignment", "sessionId") if k in task}
        for key, task in state["tasks"].items() if task["state"] in ready.ACTIVE
    }
    if active and state["phase"] not in ("done", "cancelled"):
        out["active"] = active
    if checks := protocol.checks(state):
        out["activeChecks"] = checks
    return views.compact(out, command)


def execute(args, data):
    root = wt.root_at(".")
    require(args.command in ("start", "list") or args.run, "--run required")
    require(not (args.command == "start" and args.run), "start allocates a new ID")
    if args.command == "start":
        dependencies = resolve(data.get("dependencies"))
    store = Store(root, args.run)
    if args.command == "list":
        return [{"runId": s["runId"], "root": s["original"], "phase": s["phase"]} for s in store.peers()]
    if args.command == "status":
        state = store.load()
        if args.metrics:
            return metrics.summary(state)
        if args.review_index:
            return views.review_index(state)
        if args.evidence:
            return views.evidence(state, args.evidence, args.compact)
        out = summary(state, since=args.since, full=not args.compact)
        if not args.compact:
            return out
        return compact_activity(state, out, args.command)
    if args.command == "start":
        state = scheduler.plan(store, root, data)
        if args.compact:
            state["compactChecks"] = True
        state["bundleDigest"] = bundle_digest()
        state["resolvedDependencies"] = dependencies
        state["dependencyInput"] = {
            "agents": dependencies["agents"],
            "skills": {k: data["dependencies"]["skills"][k] for k in dependencies["skills"]},
        }
        store.register(state, data.get("reviewScope"))
    pinned = store.load()
    installed = bundle_digest()
    adopting = args.command == "resume" and set(data) == {"adoptReview"}
    require(
        pinned["bundleDigest"] == installed
        or (
            adopting
            and pinned["bundleDigest"] == reviewers.PRE_TICKET_BUNDLE
            and pinned["phase"] == "reviewing"
        ),
        "installed bundle changed, restore the run version",
    )
    if not pinned.get("resolvedDependencies"):
        raise Blocked({"workflow": "restore the original loop version for this run"})
    if resolve(pinned["dependencyInput"]) != pinned["resolvedDependencies"]:
        raise Blocked({"dependencies": "paths or content changed, restore pinned dependencies"})
    if args.command == "check":
        worker = scheduler.lookup(pinned, args.assignment)["worker"]
        with lock(store.path / (worker["id"] + ".lock")):
            current = store.load()
            require(current["phase"] in ("executing", "integrating"), "inactive workflow")
            task = scheduler.lookup(current, args.assignment)
            require(task["state"] == "running" and str(root) == worker["root"], "inactive worker")
            wt.validate(
                root,
                None if current["mode"] == "parallel" else current["branch"],
                task["baseSha"],
                current["original"],
            )
            entry = worker_check(store, current, task, args.after_edit)
            if args.compact:
                return {key: entry[key] for key in ("number", "status", "snapshot")}
            return entry
    with operation(store, args.command, pinned["environment"]["timeoutSeconds"]) as admit_claims:
        state = store.load()
        require(
            args.command in ("claim", "resume") or str(root) in (state["original"], state["root"]),
            "use the recorded original or integration checkout",
        )
        before = state["revision"]
        inspect = set()
        events = []
        jobs = []
        receipts = {}
        if args.command == "checkpoint":
            require(state["revision"] == args.revision, "stale revision, reconcile status")
            interval = scheduler.window(state)
            initialized = state["phase"] == "executing" and state["events"][-1]["action"] == "initialized"
            if initialized or (interval and interval[1]):
                integration.validate_target(state, state["verifiedHead"])
                wt.clean(state["root"])
                require(not protocol.checks(state), "check still active")
                return views.implementation(state)
            require(
                state["phase"] == "reviewing" and state["events"][-1]["action"] == "frozen",
                "checkpoint requires an idle plan, an implementation boundary or a fresh review before dispatch",
            )
            sha = state["rounds"][-1]["reviewSha"]
            require(sha == state["verifiedHead"] == state["expectedHead"], "stale review")
            integration.validate_target(state, sha)
            wt.clean(state["root"])
            return views.checkpoint(state, summary(state, since=before))
        if args.command == "start":
            try:
                scheduler.initialize(store, state)
            except (OSError, ValueError, subprocess.SubprocessError) as exc:
                raise ValueError(f"run {store.id}: {exc}") from exc
        elif args.command == "claim":
            task = scheduler.lookup(state, args.assignment)
            return scheduler.claim(store, state, task, root, args.session)
        elif args.command == "advance":
            events = data.get("events", [])
            previous = set(state["requests"])
            jobs, replay, receipts = protocol.apply_events(store, state, events, handle, admit_claims)
            if args.inspect:
                inspect = {e["assignment"] for e in events
                           if e["type"] == "report" and e["requestId"] not in previous}
            if replay:
                return summary(state, since=args.since) | {"replayed": True, "receipts": receipts}
        elif adopting:
            require(str(root) == state["original"], "adopt from the original checkout")
            integration.adopt_review(store, state, data["adoptReview"], installed)
            return summary(state, full=True)
        elif args.command == "resume":
            require("adoptReview" not in data, "use adoptReview alone")
            jobs = resume(store, state, data, root)
            if args.compact:
                return compact_activity(state, summary(state, jobs, since=before), args.command)
            return summary(state, jobs, full=True)
        elif args.command == "finish":
            integration.finish(store, state, data)
            out = summary(state, since=before if args.compact else None)
            return views.compact(out, args.command) if args.compact else out
        # Drain an opted-in interval after accept. A separate empty advance refills it.
        interval = scheduler.window(state)
        if not (interval and interval[1] and events):
            jobs.extend(scheduler.dispatch(store, state, args.prepare, admit_claims))
        since = before if args.compact and args.since is None else args.since
        out = summary(state, jobs, since) | {"receipts": receipts}
        if inspect:
            views.inspect_reports(out, state, inspect)
        return views.compact(out, args.command) if args.compact else out


def main():
    cli = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""JSON input (examples in references/scheduling.md and references/cli.md)
  start --prepare 1 --input -
    dependencies, contract {goal, acs}, host {concurrent, isolatedWriters},
    tasks [{id, objective, acs, writes, ...}]. Map every AC.
    Pin checks and independent acceptance per references/environment.md.
    Without a gate, give a reason in acceptanceNotApplicable.
  advance --run RUN --prepare 1 --input -
    {"events":[]} to refill, or ordered events with type and requestId.
  finish --run RUN --input -
    {"accepted":true,"reviewSha":"SHA"} after both reviews pass.
For resume inputs see references/recovery.md.""",
    )
    if sys.argv[1:2] == ["advance"]:
        cli.epilog = """advance --run RUN --prepare 1 --input -
  {"events":[{"type":"bind","requestId":"r1","assignment":"TICKET","sessionId":"HOST_ID"}]}
  Send {"events":[]} to refill. Dispatch each new launch once.
  Use --inspect with report. Inspect needsAcceptance before accept.
  See references/cli.md for event fields and references/recovery.md for replay."""
    elif sys.argv[1:2] == ["resume"]:
        cli.epilog = """resume --run RUN --compact --input -
  Inspect status first. Send {} to reconcile, or {"retryCleanup":true}
  from the original checkout after resolving the reported cause.
  See references/recovery.md for stopped checks, setup, Git and closure."""
    cli.add_argument(
        "command", choices=["start", "advance", "status", "checkpoint", "claim", "check", "resume", "finish", "list"]
    )
    cli.add_argument("--after-edit", action="store_true")
    cli.add_argument("--run")
    cli.add_argument("--assignment")
    cli.add_argument("--session", help="bind the actual implementer session during claim")
    cli.add_argument("--prepare", type=int, default=0, help="synchronous preparation limit on start or advance (default 0)")
    cli.add_argument("--since", type=int)
    cli.add_argument("--metrics", action="store_true", help="show dispatch counts and recorded timings")
    cli.add_argument("--review-index", action="store_true", help="show frozen verification receipts and task IDs")
    cli.add_argument("--evidence", nargs="+", metavar="ID", help="select integrated task evidence in status")
    cli.add_argument("--revision", type=int, help="require this exact checkpoint revision")
    cli.add_argument("--compact", action="store_true", help="summarize successful checks, bound writer diagnostics and shorten views")
    cli.add_argument("--inspect", action="store_true", help="advance with compact checks and fresh candidate diffs")
    cli.add_argument("--input", choices=["-"])
    args = cli.parse_args()
    if (args.command == "checkpoint") != (args.revision is not None):
        cli.error("checkpoint and --revision must be used together")
    if args.metrics and (
        args.command != "status" or args.since is not None or args.evidence or args.review_index or args.compact
    ):
        cli.error("--metrics requires status without other views or --since")
    if args.review_index and (args.command != "status" or args.since is not None or args.evidence):
        cli.error("--review-index requires status without --since or --evidence")
    if args.evidence and (args.command != "status" or args.since is not None):
        cli.error("--evidence requires status without --since")
    if args.inspect and args.command != "advance":
        cli.error("--inspect requires advance")
    args.compact = args.compact or args.inspect
    if args.compact and args.command not in ("start", "advance", "status", "finish", "check", "resume"):
        cli.error("--compact supports start, advance, status, resume, finish and check")
    try:
        data = {}
        if args.input or (
            args.command in ("start", "advance", "resume", "finish") and not sys.stdin.isatty()
        ):
            data = json.loads(sys.stdin.read().strip() or "{}")
        require(isinstance(data, dict) and args.prepare >= 0, "expected JSON object and nonnegative count")
        require(args.session is None or args.command == "claim", "--session requires claim")
        token = environment.compact_output.set(args.command if args.compact else None)
        try:
            print(json.dumps(execute(args, data), separators=(",", ":")))
        finally:
            environment.compact_output.reset(token)
    except protocol.BatchError as exc:
        cli.exit(1, json.dumps(exc.details) + "\n")
    except environment.CommandFailure as exc:
        cli.exit(
            1,
            json.dumps(
                {"error": str(exc), "failure": exc.details, "action": "Inspect status before retrying"}
            )
            + "\n",
        )
    except Blocked as exc:
        cli.exit(1, str(exc) + "\n")
    except (ValueError, KeyError, TypeError, AttributeError, OSError, subprocess.SubprocessError) as exc:
        cli.exit(1, json.dumps({"error": str(exc), "action": "Inspect status before retrying"}) + "\n")


if __name__ == "__main__":
    main()
