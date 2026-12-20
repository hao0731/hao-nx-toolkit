"""Content fences for managed checks, including failing TDD steps."""

from pathlib import Path

import environment
import worktree as wt
from cleanup import identity
from state import digest, read
from worktree import require


def check_snapshot(root):
    names = wt.paths(root, "HEAD")
    names.update(
        n
        for n in wt.git(root, "ls-files", "-z", "--others", "--exclude-standard").split("\0")
        if n and not wt.handoff(n)
    )
    changes = {}
    for name in sorted(names):
        path = root / name
        if not path.exists() and not path.is_symlink():
            changes[name] = None
        else:
            require(path.parent.resolve() == path.parent, "unexpected link in changed path")
            mode, _, _, content = identity(path, path.lstat())
            changes[name] = [mode, content]
    return digest([wt.head(root), changes])


def require_current_pass(task, cfg):
    # Legacy standalone reports still get candidate verification.
    path = Path(task["checkLog"])
    tiered = cfg.get("version") == 2
    require(not tiered or path.exists(), "managed check required before READY")
    if path.exists():
        log = read(path)
        require(
            log and log[-1]["status"] == "pass"
            and log[-1]["snapshot"] == check_snapshot(Path(task["worker"]["root"])),
            "latest managed check must pass on the current snapshot before READY",
        )
        if tiered:
            last = log[-1]
            receipt = (last.get("commands") or [{}])[-1]
            tier = receipt.get("tier")
            require(last.get("stage") == "focused" and last.get("sha") == task["baseSha"]
                    and last.get("commandDigest") == environment.writer_digest(cfg, task["id"])
                    and tier in ("focused", "full") and receipt.get("tests", 0) > 0
                    and receipt.get("baseSha") == task["baseSha"]
                    and receipt.get("command") == digest(environment.check_commands(cfg, tier, task["id"])[0]),
                    "managed receipt does not match the approved focused check")
        return {
            "digest": digest(log),
            "snapshot": log[-1]["snapshot"],
            "steps": [
                [c["number"], c["status"], c["snapshot"][:12]]
                + ([c["failure"]["kind"]] if c.get("failure") else [])
                for c in log
            ],
        }
