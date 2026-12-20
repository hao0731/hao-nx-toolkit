"""Git invariants for workflow.py. The legacy CLI is read-only."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from uuid import uuid4

sys.dont_write_bytecode = True
from ready import overlaps, scope


def require(condition, message):
    if not condition:
        raise ValueError(message)


# A surviving Git command (including hooks) or test must retain its controller's lock.
child_fds = ContextVar("child_fds", default=())


@contextmanager
def inherit_lock(handle):
    token = child_fds.set((handle.fileno(),) if os.name == "posix" else ())
    try:
        yield
    finally:
        child_fds.reset(token)


def git(root, *args, env=None, stderr=None):
    result = subprocess.run(
        ["git", "-C", root, *args], stdout=subprocess.PIPE, stderr=stderr,
        check=True, env=env, pass_fds=child_fds.get()
    )
    return os.fsdecode(result.stdout).rstrip("\n")


def head(root):
    return git(root, "rev-parse", "--verify", "HEAD")


def check_idle(root):
    git_dir = Path(git(root, "rev-parse", "--absolute-git-dir"))
    for marker in (
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
        "BISECT_START",
        "index.lock",
    ):
        require(not (git_dir / marker).exists(), f"{root}: operation in progress ({marker})")


def handoff_path(root, session, role, number):
    require(isinstance(session, str) and session.strip(), "missing handoff identity")
    key = session
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", key):
        key = "sha256." + hashlib.sha256(session.encode()).hexdigest()
    suffix = f"{role}-reviewer-review" if role else "incremental"
    return Path(root) / ".handoff" / f"{key}-{suffix}-{number}.md"


def valid_handoff(path, supplied):
    relative = ".handoff/" + path.name
    return (str(path) == supplied and handoff(relative) and path.resolve() == path and path.is_file()
            and not git(path.parent.parent, "ls-files", "--", relative))


def handoff(path):
    return re.fullmatch(
        r"\.handoff/(?:[A-Za-z0-9][A-Za-z0-9_-]*|sha256\.[a-f0-9]{64})-"
        r"(incremental|(policy|goal)-reviewer-review)-[1-9][0-9]*\.md",
        path,
    )


def clean(root, ignored=False):
    args = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"]
    if ignored:
        args.append("--ignored=matching")
    for row in git(root, *args).split("\0"):
        # Never remove a checkout containing metadata, even when Git ignores it.
        if not row or (not ignored and row.startswith("?? ") and handoff(row[3:])):
            continue
        raise ValueError(f"{root}: changes or local files present, preserve and inspect")


def paths(root, *revisions):
    names = git(
        root,
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--name-only",
        "-z",
        *revisions,
        "--",
    )
    return set(names.split("\0")) - {""}


def verify(names, writes):
    require(names, "empty increment")
    for name in names:
        require(
            ".handoff" not in scope(name).parts
            and any(scope(w) == scope(name) or scope(w) in scope(name).parents for w in writes),
            f"outside write scope: {name!r}",
        )
    return sorted(names)


def root_at(cwd):
    require(
        not any(
            os.environ.get(k) for k in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR")
        ),
        "unexpected Git environment",
    )
    return Path(git(cwd, "rev-parse", "--show-toplevel")).resolve(strict=True)


def branch_at(root):
    return git(root, "symbolic-ref", "--quiet", "HEAD")


def registered(owner, root):
    entry = "worktree " + str(root)
    try:
        rows = git(owner, "worktree", "list", "--porcelain", "-z", stderr=subprocess.PIPE)
        return entry in rows.split("\0")
    except subprocess.CalledProcessError as exc:
        if exc.returncode != 129:
            raise
    # Git 2.34 prints unescaped paths. Compare complete registration files instead.
    require("\n" not in entry, "ambiguous worktree path on legacy Git")
    common = Path(git(owner, "rev-parse", "--path-format=absolute", "--git-common-dir"))
    if Path(root) == Path(owner) and Path(git(owner, "rev-parse", "--absolute-git-dir")) == common:
        return True
    directory = common / "worktrees"
    if not directory.exists():
        return False
    for link in directory.iterdir():
        target = Path(os.fsdecode((link / "gitdir").read_bytes().removesuffix(b"\n")))
        require(target.is_absolute() and target.name == ".git", "invalid worktree registration")
        if target.parent == Path(root):
            return True
    return False


def validate(root, branch, sha, owner=None):
    root = Path(root)
    require(root == root.resolve(strict=True) == root_at(root), "worktree identity changed")
    if owner:
        require(registered(owner, root), "worktree registration changed")
        require(
            git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")
            == git(owner, "rev-parse", "--path-format=absolute", "--git-common-dir"),
            "worker belongs to another repository",
        )
    check_idle(root)
    if branch:
        require(branch_at(root) == branch, "branch changed")
    else:
        require(git(root, "rev-parse", "--abbrev-ref", "HEAD") == "HEAD", "worker is not detached")
    require(head(root) == sha, "unexpected HEAD")


def checkout_identity(root):
    """A path, a detached HEAD and even a commit can all be reused after delivery."""
    git_dir = Path(git(root, "rev-parse", "--absolute-git-dir"))
    info = Path(root).stat()
    return [str(git_dir), git_dir.stat().st_ino, info.st_dev, info.st_ino]


def create(owner, path, base, branch=None, env=None):
    path = Path(path)
    require(
        not path.exists() and not path.is_symlink() and path.resolve() == path,
        "occupied or redirected worktree path",
    )
    args = ["-b", branch.removeprefix("refs/heads/")] if branch else ["--detach"]
    git(owner, "worktree", "add", *args, str(path), base, env=env)
    validate(path, branch, base, owner)
    clean(path)


def inspect(root, writes):
    git(root, "diff", "--cached", "--quiet", "HEAD", "--")
    names = paths(root, "HEAD")
    new = git(root, "ls-files", "-z", "--others", "--exclude-standard")
    names.update(x for x in new.split("\0") if x and not handoff(x))
    return verify(names, writes)


def snapshot(root, writes, folder):
    """Preview the actual Git tree, including added files and modes, without touching the real index."""
    names = inspect(root, writes)
    index = folder / ("preview-" + uuid4().hex)
    env = dict(os.environ, GIT_INDEX_FILE=str(index))
    try:
        git(root, "read-tree", "HEAD", env=env)
        git(root, "--literal-pathspecs", "add", "--", *names, env=env)
        tree = git(root, "write-tree", env=env)
        require(verify(paths(root, "HEAD", tree), writes) == names, "unexpected staged paths")
        return tree, names
    finally:
        index.unlink(missing_ok=True)


def prove_commit(root, base, sha, tree):
    require(
        git(root, "show", "-s", "--format=%P", sha) == base
        and git(root, "rev-parse", sha + "^{tree}") == tree,
        "commit changed after approval",
    )
    clean(root)


def collisions(root, affected):
    local = git(root, "ls-files", "--others", "--ignored", "--directory", "--exclude-standard", "-z").split(
        "\0"
    )
    require(not overlaps(affected, [x for x in local if x]), "incoming paths overlap ignored local files")


def compatible(root, base, target, task):
    git(root, "merge-base", "--is-ancestor", base, target)
    require(
        not overlaps(paths(root, base, target), task["writes"] + task.get("reads", [])),
        "stale input or output, re-evaluate the increment",
    )


def integrate(root, branch, worker, task, expected, env=None):
    base, commit = task["baseSha"], task["commitSha"]
    validate(worker, None, commit, root)
    prove_commit(worker, base, commit, task["candidate"])
    clean(root)
    affected = verify(paths(worker, base, commit), task["writes"])
    compatible(root, base, expected, task)
    collisions(root, affected)
    validate(root, branch, expected)
    if expected == base:
        git(root, "merge", "--ff-only", "--no-overwrite-ignore", commit, env=env)
    else:
        git(root, "cherry-pick", commit, env=env)
    return head(root)


def prove_apply(root, expected, result, task):
    diff = ("diff", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff", "-z")
    require(
        git(root, "show", "-s", "--format=%P", result) == expected
        and git(root, *diff, expected, result, "--")
        == git(root, *diff, task["baseSha"], task["commitSha"], "--"),
        "unexpected integration result, preserve both worktrees",
    )
    clean(root)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("list", "inspect"))
    parser.add_argument("id", nargs="?")
    args = parser.parse_args()
    root = root_at(".")
    records = Path(git(root, "rev-parse", "--absolute-git-dir")) / "ail-parallel"
    require(not records.is_symlink(), "unexpected records directory")
    rows = [
        json.loads(f.read_text(encoding="utf-8"))
        for f in sorted(records.glob("*.json"))
        if not f.is_symlink()
    ]
    if args.command == "list":
        return rows
    for record in rows:
        if record["id"] == args.id:
            validate(record["path"], None, record["base"], root)
            return {"paths": inspect(record["path"], record["writes"]), "base": record["base"]}
    parser.error("unknown legacy id, use workflow.py status for new runs")


if __name__ == "__main__":
    print(json.dumps(main()))
