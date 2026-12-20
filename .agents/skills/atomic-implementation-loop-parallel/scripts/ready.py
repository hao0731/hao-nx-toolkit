"""Select a safe subset of pending increments from a JSON task list on stdin."""

import argparse
import json
import sys
from graphlib import TopologicalSorter
from pathlib import PurePosixPath

ACTIVE = {
    "reserved",
    "preparing",
    "launch_pending",
    "running",
    "ready",
    "verifying",
    "committing",
    "integrating",
    "applied",
    "interrupted",
    "stale",
    "failed",
    "repair_required",
}
FIELDS = {"id", "state", "dependsOn", "reads", "writes", "consumes", "produces", "resources"}
STATES = ACTIVE | {"pending", "integrated", "blocked"}


def scope(value):
    """Workspace-relative literal paths. A directory covers its whole subtree."""
    if not isinstance(value, str) or "\x00" in value or ".git" in value.casefold().split("/"):
        raise ValueError("unsafe scope")
    path = PurePosixPath(value)
    if (
        not value
        or path.is_absolute()
        or ".." in path.parts
        or ":" in value
        or any(c in value for c in "\\*?")
        or ".git" in path.parts
    ):
        raise ValueError(f"invalid path scope: {value!r}")
    return path


def overlaps(left, right):
    # Be conservative on case-insensitive worktrees, including linked checkouts.
    first = [scope(p.casefold()) for p in left]
    second = [scope(p.casefold()) for p in right]
    return any(a == b or a in b.parents or b in a.parents for a in first for b in second)


def paths_for(task):
    return {scope(p) for p in task.get("reads", []) + task["writes"]}


def covers(scopes, name):
    """Exact Git paths for sharing. Conflict checks stay conservative."""
    path = scope(name)
    return path in scopes or not scopes.isdisjoint(path.parents)


def conflicts(a, b):
    return (
        overlaps(a["writes"], b["writes"] + b.get("reads", []))
        or overlaps(b["writes"], a.get("reads", []))
        or bool(set(a.get("resources", [])) & set(b.get("resources", [])))
    )


def producers(tasks):
    owners = {}
    for task in tasks:
        for contract in task.get("produces", []):
            if contract in owners:
                raise ValueError(f"multiple producers for {contract}")
            owners[contract] = task["id"]
    return owners


def dependencies(task, owners):
    return set(task.get("dependsOn", [])) | {owners[c] for c in task.get("consumes", [])}


def select(tasks, limit, unavailable=()):
    if type(limit) is not int or limit < 1 or not isinstance(tasks, list):
        raise ValueError("expected a task array and a positive limit")
    by_id = {}
    lists = FIELDS - {"id", "state"}
    for t in tasks:
        if not isinstance(t, dict) or t.keys() - lists - {"id", "state"}:
            raise ValueError("pass only known scheduling fields")
        key = t["id"]
        if not isinstance(key, str) or not key or key in by_id or t["state"] not in STATES:
            raise ValueError(f"invalid or duplicate task: {key!r}")
        for field in lists:
            values = t.get(field, [])
            if not isinstance(values, list) or not all(isinstance(x, str) and x for x in values):
                raise ValueError(f"invalid {field} in {key}")
        if not t["writes"]:
            raise ValueError(f"missing write scope in {key}")
        for path in t["writes"] + t.get("reads", []):
            scope(path)
        by_id[key] = t

    owners = producers(tasks)
    edges = {}
    for key, t in by_id.items():
        deps = dependencies(t, owners)
        if deps - by_id.keys():
            raise ValueError(f"unknown dependencies in {key}")
        edges[key] = deps
    order = list(TopologicalSorter(edges).static_order())
    depth = dict.fromkeys(order, 1)
    for key in reversed(order):
        for dep in edges[key]:
            depth[dep] = max(depth[dep], 1 + depth[key])

    done = {k for k, t in by_id.items() if t["state"] == "integrated"}
    occupied, selected = [], []
    for key, t in by_id.items():
        if (t["state"] in ACTIVE or key in done) and edges[key] - done:
            raise ValueError(f"unsatisfied dependency for {key}")
        if t["state"] in ACTIVE:
            if any(conflicts(t, a) for a in occupied):
                raise ValueError(f"overlapping active assignments at {key}")
            occupied.append(t)
    if len(occupied) > limit:
        raise ValueError("active increments exceed the limit")
    for key in sorted(by_id, key=lambda item: (-depth[item], item)):
        t = by_id[key]
        if set(t.get("resources", [])) & set(unavailable):
            continue
        if len(occupied) >= limit:
            break
        if t["state"] != "pending" or edges[key] - done:
            continue
        if not any(conflicts(t, a) for a in occupied):
            selected.append(key)
            occupied.append(t)
    return selected


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=3)
    args = parser.parse_args()
    try:
        print(json.dumps(select(json.load(sys.stdin), args.limit)))
    except (ValueError, TypeError, KeyError) as error:
        parser.error(str(error))
