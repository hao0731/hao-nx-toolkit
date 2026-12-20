"""Project reviewed file hints into a first assignment. Never reuse test evidence."""

import subprocess

import ready
import worktree as wt


def validate(root, tree, paths, notes):
    wt.require(
        isinstance(notes, dict) and len(notes) <= 3
        and all(path in paths and path.isprintable() and isinstance(note, str)
                and note.strip() and note.isprintable() and len(note) <= 160
                for path, note in notes.items()),
        "discoveryNotes: use up to three changed file paths with single-line facts (1-160 characters)",
    )
    if notes:
        entries = wt.git(root, "--literal-pathspecs", "ls-tree", "-z", tree, "--", *notes)
        files = {row.split("\t", 1)[1] for row in entries.split("\0") if row.startswith("100")}
        wt.require(files == set(notes), "discoveryNotes require regular files in the candidate")


def current(root, source, base):
    sha = source["integratedSha"]
    if sha == base:
        return True
    try:
        wt.git(root, "merge-base", "--is-ancestor", sha, base)
        wt.git(root, "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv",
               "--quiet", sha, base, "--", *sorted(ready.paths_for(source)))
    except (OSError, subprocess.CalledProcessError):
        return False
    return True


def collect(state, task):
    if task["attempt"] != 1:
        return {}, 0
    root, base = state["root"], task["baseSha"]
    scopes = ready.paths_for(task)
    notes = {}
    if state.get("discoveryNotes"):
        changed = wt.paths(root, state["baseSha"], base)
        for path, note in state["discoveryNotes"].items():
            if path not in changed and ready.covers(scopes, path):
                notes[path] = note

    tasks = state["tasks"]
    ranked = []
    for key in ready.dependencies(task, ready.producers(tasks.values())):
        source = tasks[key]
        facts = source.get("evidence", {}).get("discoveryNotes")
        if not facts or source["state"] != "integrated":
            continue
        selected = sorted(path for path in facts if ready.covers(scopes, path))
        if selected and current(root, source, base):
            ranked.extend((i, key, path, facts[path]) for i, path in enumerate(selected))
    # Give each producer one slot before taking its second or third fact.
    upstream = {}
    for _, _, path, note in sorted(ranked):
        upstream.setdefault(path, note)
        if len(upstream) == 6:
            break
    return {**notes, **upstream}, len(upstream)
