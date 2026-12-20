"""Small, crash-safe snapshots. The registry is the set of live snapshots, not a second database."""

import contextlib
import errno
import hashlib
import json
import os
import re
import tempfile
import time
from pathlib import Path
from uuid import uuid4

import metrics
import reviewers
from worktree import git, require


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def bundle_digest():
    root = Path(__file__).resolve().parents[1]
    return digest(
        {
            p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for pattern in (
                "*.md",
                "scripts/*.py",
                "references/**/*.md",
                "references/shared/*.json",
                "references/shared/*.py",
            )
            for p in root.glob(pattern)
        }
    )


def directory(path):
    path.mkdir(mode=0o700, exist_ok=True)
    require(path.resolve(strict=True) == path and path.is_dir(), "unsafe metadata path")
    return path


def atomic(path, data):
    require(not path.is_symlink(), "unexpected state link")
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf8") as f:
            json.dump(data, f, separators=(",", ":"), allow_nan=False)
            f.flush()
            os.fsync(f.fileno())
        os.replace(name, path)
        if os.name == "posix":
            fd = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
    finally:
        Path(name).unlink(missing_ok=True)


def read(path):
    require(path.resolve(strict=True) == path, "unexpected metadata link")
    return json.loads(path.read_text(encoding="utf8"))


@contextlib.contextmanager
def lock(path, wait=False, timeout=0):
    require(not path.is_symlink(), "unexpected lock link")
    with path.open("a+b") as handle:
        deadline = time.monotonic() + timeout
        while True:
            try:
                if os.name == "nt":
                    import msvcrt

                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK if wait else msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(handle, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
                break
            except OSError as exc:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or exc.errno not in (errno.EACCES, errno.EAGAIN):
                    raise ValueError("busy: " + path.name) from exc
                time.sleep(min(.1, remaining))
        yield handle  # closing the descriptor releases the lock, including after process death


class Store:
    def __init__(self, root, run_id=None):
        self.common = Path(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")).resolve(
            strict=True
        )
        require(self.common.is_dir(), "cannot locate common Git directory")
        self.meta = directory(self.common / "ail-parallel")
        self.runs = directory(self.meta / "runs")
        self.id = run_id or uuid4().hex
        require(re.fullmatch("[a-f0-9]{32}", self.id), "invalid run ID")
        self.path = self.runs / self.id
        require(self.path.resolve() == self.path, "invalid run path")

    def registry(self):
        return lock(self.meta / "registry.lock", wait=True)

    def load(self, path=None):
        path = path or self.path
        record = read(path / "state.json")
        require(
            record["schemaVersion"] == 1
            and record["runId"] == path.name
            and record["common"] == str(self.common),
            "wrong repository or unsupported state version",
        )
        return record

    def peers(self, include_closed=False):
        for path in sorted(self.runs.iterdir()):
            if path != self.path and (path / "state.json").exists():
                state = self.load(path)
                if include_closed or state["phase"] not in ("done", "cancelled"):
                    yield state

    def save(self, state, action, task=None, *, affected=(), cleanup=None):
        state["revision"] += 1
        event = {"revision": state["revision"], "action": action, "phase": state["phase"]}
        if task:
            event.update(id=task["id"], state=task["state"], attempt=task["attempt"])
        if cleanup:
            event["cleanup"] = cleanup
        if affected:
            event["changes"] = {k: state["tasks"][k]["state"] for k in affected}
        metrics.record(state, event, task)
        state["events"].append(event)
        atomic(self.path / "state.json", state)

    def register(self, state, scope=None):
        with self.registry():
            # Per-worktree records written by pre-workflow versions have no verification receipts.
            for loc in [self.meta, *(self.common / "worktrees").glob("*/ail-parallel")]:
                require(
                    not (loc / "integrating").exists() and not any(loc.glob("*.json")),
                    "reconcile legacy worker records first",
                )
            roots = {state["original"], state["root"]}
            branches = {state["targetBranch"], state["branch"]}
            history = []
            for peer in self.peers(include_closed=True):
                require(
                    not roots.intersection(peer["retained"]), "checkout retained by run " + peer["runId"]
                )
                if peer["phase"] in ("done", "cancelled"):
                    if reviewers.same_work(state, peer):
                        history.append(peer)
                    continue
                claimed = set(peer["environment"].get("resources", []))
                for task in peer["tasks"].values():
                    if task["state"] not in ("pending", "integrated", "blocked"):
                        claimed.update(task.get("resources", []))
                require(
                    not claimed.intersection(state["environment"].get("resources", [])),
                    "shared environment resource already reserved",
                )
                require(
                    not roots.intersection([peer["original"], peer["root"]])
                    and not branches.intersection([peer["targetBranch"], peer["branch"]]),
                    "worktree or branch already owned by run " + peer["runId"],
                )
            reviewers.inherit_review(state, history, scope)
            self.path.mkdir(mode=0o700)
            self.save(state, "registered")


def settle(state, key, status="completed", **result):
    """Commit with the corresponding domain change, including when resume owns the transition."""
    receipt = state["requests"][key]
    require(receipt["status"] == "in_progress", "request already settled")
    receipt.update(status=status, revision=state["revision"] + 1, **result)
