"""Prove ownership of disposable outputs in a new checkout. Never follow links."""

import hashlib
import os
import stat
import sys
from pathlib import Path

from state import atomic, read
from worktree import checkout_identity, clean, git, registered, require, validate


def identity(path, info):
    kind = info.st_mode
    if stat.S_ISLNK(kind):
        value = os.readlink(path)
    elif stat.S_ISDIR(kind):
        value = None
    elif stat.S_ISREG(kind):
        sha = hashlib.sha256()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 512), b""):
                sha.update(chunk)
        value = sha.hexdigest()
    else:
        raise ValueError("special file: " + str(path))
    return [kind, info.st_dev, info.st_ino, value]


def walk(root, directory=None, skip=()):
    device = root.stat().st_dev
    for entry in os.scandir(directory or root):
        if not directory and entry.name == ".git":
            continue
        path = Path(entry.path)
        if path in skip:
            continue
        info = entry.stat(follow_symlinks=False)
        require(
            entry.name != ".git"
            and not getattr(info, "st_file_attributes", 0) & 1024
            and info.st_dev == device,
            "nested repository, junction or mount",
        )
        yield path, info
        if stat.S_ISDIR(info.st_mode):
            yield from walk(root, path, skip)


def inventory(root, outputs, full=False, skip=()):
    """Only new private roots are eligible. Include empty directories and ignored descendants."""
    tracked = set(git(root, "ls-files", "-z").split("\0"))
    parents = {p.as_posix() for name in tracked for p in Path(name).parents}
    result = {}
    for path, info in walk(root, skip=skip):
        name = path.relative_to(root).as_posix()
        if name in tracked or (name in parents and stat.S_ISDIR(info.st_mode)):
            continue
        if full or any(name == item or name.startswith(item + "/") for item in outputs):
            result[name] = identity(path, info)
    return result


def runtime_files(worker):
    root = Path(worker["runtime"])
    require(root.resolve(strict=True) == root, "runtime redirected")
    require(not (root / ".git").exists() and not (root / ".git").is_symlink(), "unexpected metadata")
    return {p.relative_to(root).as_posix(): identity(p, info) for p, info in walk(root)}


def update_manifest(path, before, after):
    known = read(path) if path.exists() else {}
    # Never adopt a pre-existing or externally changed file, even when it changes again.
    owned = {
        k: v
        for k, v in after.items()
        if (k not in before or before[k] == known.get(k))
        and ".handoff" not in Path(k).parts
        and not Path(k).name.startswith(".env")
    }
    atomic(path, owned)


def dependency_roots(worker):
    return {name for name in worker["outputs"] if Path(name).name == "node_modules"}


def managed_files(worker, setup):
    if not worker["managed"]:
        return {}
    root = Path(worker["root"])
    frozen = set() if setup else dependency_roots(worker)
    outputs = set(worker["outputs"]) - frozen
    if not outputs:
        return {}
    return inventory(root, outputs, skip={root / name for name in frozen})


def record(worker, before, runtime, setup=False):
    """Invoked only after an exclusive managed command, never on an arbitrary worker return."""
    update_manifest(Path(worker["runtime"] + ".outputs"), runtime, runtime_files(worker))
    if not worker["managed"]:
        return
    after = managed_files(worker, setup)
    if setup:
        # Freeze the install separately. A later check cannot claim ownership
        # of unexpected changes in a dependency tree. Rebuilds re-prove ownership.
        roots = dependency_roots(worker)
        if roots:
            def extract(files):
                return {name: files.pop(name) for name in list(files)
                        if any(name == r or name.startswith(r + "/") for r in roots)}
            update_manifest(Path(worker["manifest"] + ".dependencies"), extract(before), extract(after))
    update_manifest(Path(worker["manifest"]), before, after)


def remove(owner, worker, sha, branch=None):
    root = Path(worker["root"])
    require(worker.get("managed") and root != Path(owner), "not a managed tree")
    validate(root, branch, sha, owner)
    require(worker.get("identity") == checkout_identity(root), "checkout ownership changed")
    clean(root)
    manifest = Path(worker["manifest"])
    owned = read(manifest) if manifest.exists() else {}
    frozen = Path(worker["manifest"] + ".dependencies")
    if frozen.exists():
        owned.update(read(frozen))
    actual = inventory(root, worker["outputs"], full=True)
    if notes := worker.get("reviewHandoffs"):
        owned.update(notes)
        require(all(owned.get(k) == v for k, v in actual.items()), "unknown or changed files, keep checkout")
        # Link without overwriting. Only the same archived inode permits a cleanup retry.
        for name, expected in notes.items():
            if name == ".handoff":
                continue
            source, target = root / name, manifest.parent / Path(name).name
            if not os.path.lexists(target):
                require(name in actual and source.lstat().st_nlink == 1, "missing or linked handoff")
                os.link(source, target, follow_symlinks=False)
            require(target.resolve() == target and identity(target, target.lstat()) == expected
                    and target.lstat().st_nlink == 1 + (name in actual), "review archive collision")
    remove_files(root, actual, owned)
    validate(root, branch, sha, owner)
    clean(root, ignored=True)
    require(not inventory(root, [], full=True), "unexpected local files")
    git(owner, "worktree", "remove", str(root))
    require(not root.exists() and not registered(owner, root), "incomplete worktree removal")


def remove_files(root, actual, owned):
    for name, info in actual.items():
        require(
            owned.get(name) == info, "unknown or modified local file, keep checkout: " + str(root / name)
        )
    for name in sorted(actual, key=lambda n: n.count("/"), reverse=True):
        path = root / name
        require(
            path.parent.resolve(strict=True) == path.parent
            and identity(path, path.lstat()) == actual[name],
            "output changed during cleanup",
        )
        if stat.S_ISDIR(actual[name][0]):
            path.rmdir()
        else:
            path.unlink()


def clear_runtime(worker):
    root = Path(worker["runtime"])
    if not root.exists():
        return
    actual = runtime_files(worker)
    known = read(Path(worker["runtime"] + ".outputs"))
    remove_files(root, actual, known)
    root.rmdir()


def guidance(state):
    """Project recorded ownership without touching the retained paths or attempting Git operations."""
    if not state.get("integration"):
        return
    phase, target, owner = state["phase"], state["integration"], state["original"]
    paths = dict.fromkeys(state["retained"])
    for task in state["tasks"].values():
        if task["state"] != "integrated" or phase == "cancelled":
            continue
        for attempt in [task, *task.get("repairs", [])]:
            worker = attempt.get("worker", {})
            if worker.get("managed") and worker["root"] != state["root"] and worker["phase"] != "removed":
                paths[worker["root"]] = worker
    delivered = phase in ("delivered", "done")
    if delivered and target["phase"] in ("retained", "cleanup_pending"):
        paths[target["root"] if target["managed"] else target["runtime"]] = target
    items = []
    if delivered and target["managed"] and target["phase"] == "removed" and not target.get("branchReleased"):
        items.append({
            "branch": state["branch"], "reason": "temporary branch release pending, check tip and Git locks",
            "action": "retryCleanup" if phase == "done" else "resume",
            "inspect": ["git", "-C", owner, "show-ref", "--verify", state["branch"]],
        })
    if not paths and not items:
        return
    reasons = {e["cleanup"]["path"]: e["cleanup"]["reason"] for e in state["events"] if e.get("cleanup")}
    for task in state["tasks"].values():
        for old in task.get("history", []):
            if old.get("stale"):
                reasons[old["root"]] = "stale attempt, unverified checkout"
    for path, worker in paths.items():
        action = "preserve"
        reason = "cancelled run" if phase == "cancelled" else "no verified cleanup owner"
        if worker:
            if phase == "delivered" and worker is target:
                action = "resume"
            elif phase not in ("executing", "done") or state.get("finalRequest") or state.get("finalFailure"):
                action = "wait"
            else:
                action = "retryCleanup"
            reason = worker.get("reason") or "cleanup interrupted"
        inspect = ["git", "--no-optional-locks", "-C", path, "status", "--short", "--ignored=matching"]
        if worker and (worker.get("runtimeBlocked") or not worker["managed"]):
            inspect = [sys.executable, "-B", "-c", "import os, sys; print(os.listdir(sys.argv[1]))", worker["runtime"]]
        items.append({"path": path, "reason": reasons.get(path, reason), "action": action, "inspect": inspect})
    details = {"items": items}
    if any(i["action"] in ("retryCleanup", "resume") for i in items):
        details["retry"] = {
            "when": "After inspection and resolution only. Preserve unknown files and handoffs.",
            "cwd": owner,
            "argv": [sys.executable, "-B", str(Path(__file__).resolve().with_name("workflow.py")),
                     "resume", "--compact", "--run", state["runId"], "--input", "-"],
            "input": ({"accepted": True, "reviewSha": state["verifiedHead"]} if phase == "delivered"
                      else {"retryCleanup": True}),
        }
    return details
