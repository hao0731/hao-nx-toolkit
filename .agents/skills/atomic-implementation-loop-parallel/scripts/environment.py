"""Versioned project setup and verification, using argv and an explicit checkout."""

from contextvars import ContextVar
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from uuid import uuid4

from cleanup import managed_files, record, runtime_files
from ready import scope
from state import atomic, digest, directory, lock, read
from worktree import child_fds, clean, git, head, inherit_lock, require

compact_output = ContextVar("compact_output", default=None)

MARKERS = {
    "node": [
        "package.json",
        "package-lock.json",
        "pnpm-lock.yaml",
        "yarn.lock",
        "pnpm-workspace.yaml",
        ".nvmrc",
        ".node-version",
    ],
    "nx": ["nx.json"],
    "go": ["go.mod", "go.work", "go.sum"],
    "python": ["pyproject.toml", "requirements.txt", "uv.lock", "poetry.lock"],
    "java": ["pom.xml", "build.gradle", "build.gradle.kts", "mvnw", "gradlew"],
    "compose": ["compose.yml", "compose.yaml", "docker-compose.yml", "docker-compose.yaml"],
}
INPUTS = {n for names in MARKERS.values() for n in names} | {
    ".npmrc",
    ".pnpmfile.cjs",
    ".ail/config.json",
    "project.json",
    ".yarnrc.yml",
}
STAGES = ("bootstrap", "verify", "baseline", "candidate", "integrated", "final")
COUNTED = ("baseline", "focused", "candidate", "integrated", "full")


def discover(root):
    files = git(root, "ls-files", "-z").split("\0")
    names = {Path(f).name for f in files}
    return {k: sorted(set(v) & names) for k, v in MARKERS.items() if names.intersection(v)}


def fingerprint(root):
    # Candidates include new, unstaged manifests. Detect them before approving the commit.
    paths = git(root, "ls-files", "--cached", "--others", "--exclude-standard", "-z").split("\0")
    return digest(
        {
            p: hashlib.sha256((root / p).read_bytes()).hexdigest()
            for p in paths
            if (p in INPUTS or Path(p).name in INPUTS or p.startswith("patches/"))
            and (root / p).is_file()
            and not (root / p).is_symlink()
        }
    )


def normalize(tool, value):
    value = value.strip()
    if tool in ("node", "pnpm") and re.fullmatch(r"v\d+\.\d+\.\d+", value):
        return value[1:]
    return value


def entrypoint(argv):
    """Only infer a literal runner. Product arguments and indirect inputs are distinct."""
    script = argv[0]
    if re.fullmatch(r"(?:python(?:3(?:[.]\d+)?)?|node|sh|bash)(?:\.exe)?", Path(script).name):
        args = iter(argv[1:])
        for arg in args:
            if arg == "--test-reporter":
                next(args, None)
            elif arg not in ("-B", "-u", "-I", "--test", "--") and not arg.startswith("--test-reporter="):
                return Path(arg).as_posix() if not arg.startswith("-") else None
        return None
    return Path(script).as_posix()


def settings(root, payload):
    files = git(root, "ls-tree", "-r", "-z", "--name-only", "HEAD").split("\0")
    trusted = payload.get("trustProject") is True
    cfg = {}
    if ".ail/config.json" in files:
        require(trusted, "review committed .ail/config.json before setting trustProject")
        cfg = json.loads(git(root, "show", "HEAD:.ail/config.json"))
    inline = payload.get("environment", {})
    require(isinstance(cfg, dict) and isinstance(inline, dict), "expected environment object")
    # A caller can add independent checks, never replace a project-owned gate.
    gates = cfg.get("acceptance", {})
    extra = inline.get("acceptance", {})
    require(isinstance(gates, dict) and isinstance(extra, dict), "expected named acceptance checks")
    require(not gates.keys() & extra.keys(), "cannot override project acceptance checks")
    if cfg.get("version") == 2 or inline.get("version") == 2:
        # A trusted v1 project may opt in at start, retaining its final and permanent gates.
        locked = {"final", "verify", "probes"}
        if cfg.get("version") == 2:
            locked.add("version")
            require(all(inline[k] == cfg.get(k, []) for k in inline.keys() & set(COUNTED)),
                    "cannot override protected project tiers")
        else:
            inherited = [k for k in COUNTED if cfg.get(k) and k not in inline]
            require(not inherited, "v1 to v2: specify counted runners or [] for " + ", ".join(inherited))
        require(all(inline[k] == cfg[k] for k in locked & inline.keys() & cfg.keys()),
                "cannot override protected project verification")
    protected = []
    for source in (cfg, inline):
        paths = source.get("protectedPaths", [])
        require(isinstance(paths, list), "expected protectedPaths as a list")
        for name in paths:
            require(str(scope(name)) == name and name in files, "protect exact tracked files")
            protected.append(name)
    cfg.update(inline)
    gates = {**gates, **extra}
    require(all(re.fullmatch(r"[A-Za-z0-9_-]+", key) for key in gates), "invalid acceptance name")
    required = payload.get("requiredAcceptance", [])
    require(isinstance(required, list) and all(isinstance(k, str) for k in required),
            "expected required acceptance names")
    for key in required:
        require(key in gates, "missing required acceptance check: " + key)
    if gates:
        cfg["acceptance"] = gates
    if payload.get("trustProject") is True:
        require(
            git(root, "diff", "--name-only", "HEAD", "--", ".ail/config.json") == "",
            "commit or reconcile pending project configuration first",
        )
    fields = {
        "version",
        "probes",
        "acceptance",
        "timeoutSeconds",
        "maxConcurrentBootstrap",
        "tools",
        "generated",
        "requiredEnvNames",
        "managedPaths",
        "protectedPaths",
        "offline",
        "resources",
        "pnpm",
        "rebuild",
    }
    version = cfg.get("version", 1)
    stages = STAGES + (("focused", "full") if version == 2 else ())
    require(
        not cfg.keys() - fields - set(stages) and type(version) is int and version in (1, 2),
        "unsupported environment setting or schema",
    )
    if version == 2:
        require("checks" not in payload, "move top-level checks into v2 tiers, verify or final")
        require(cfg.get("full") and cfg.get("final"), "v2 requires full and final checks")
    else:
        cfg.setdefault("candidate", payload.get("checks"))
        require(cfg["candidate"], "supply required checks in checks or environment.candidate")
    probes = cfg.get("probes", {})
    require(
        isinstance(probes, dict)
        and all(re.fullmatch(r"[A-Za-z0-9_-]+", name) for name in probes),
        "expected named capability probes",
    )
    required = payload.get("requiredCapabilities", [])
    require(isinstance(required, list) and all(isinstance(k, str) for k in required),
            "expected capability names")
    for name in required:
        require(name in probes, "missing required probe: " + name)
    for stage in (*stages, "probes", "acceptance"):
        commands = (list(cfg.get(stage, {}).values()) if stage in ("probes", "acceptance")
                    else cfg.get(stage, []))
        require(
            isinstance(commands, list)
            and all(
                isinstance(c, list) and c and all(isinstance(a, str) and a for a in c) for c in commands
            ),
            "expected argv lists",
        )
        if version == 2 and stage in COUNTED:
            require(len(commands) <= 1, "use one counted test runner per tier")
        # v1 may target editable tests directly. Counted adapters and permanent gates are trusted.
        if stage in ("acceptance", "probes", "verify", "final") or (version == 2 and stage in COUNTED):
            protected.extend(p for p in map(entrypoint, commands) if p in files)
    if protected:
        cfg["protectedPaths"] = sorted(set(protected))
        cfg["protectedBase"] = head(root)
    for name in ("managedPaths", "generated", "resources", "requiredEnvNames"):
        require(
            isinstance(cfg.get(name, []), list)
            and all(isinstance(x, str) and x for x in cfg.get(name, [])),
            "invalid " + name,
        )
    for output in cfg.get("managedPaths", []) + cfg.get("generated", []):
        require(
            str(scope(output)) == output and output != "." and ".handoff" not in scope(output).parts,
            "unsafe output scope",
        )
    for field, default in (("maxConcurrentBootstrap", 1), ("timeoutSeconds", 300)):
        value = cfg.setdefault(field, default)
        require(type(value) is int and value > 0, "invalid " + field)
    cfg.setdefault("tools", {})
    require(
        isinstance(cfg["tools"], dict)
        and all(isinstance(k, str) and isinstance(v, str) for k, v in cfg["tools"].items()),
        "tools must map commands to exact versions",
    )
    cfg["tools"] = {tool: normalize(tool, version) for tool, version in cfg["tools"].items()}
    for key in ("pnpm", "offline", "rebuild"):
        require(type(cfg.get(key, False)) is bool, "invalid boolean option " + key)
    auto = "pnpm-lock.yaml" in files and "package.json" in files
    if auto and not cfg.get("bootstrap") and "pnpm" not in cfg:
        require(not {"yarn.lock", "package-lock.json"}.intersection(files), "ambiguous package manager")
        cfg["pnpm"] = True
    if cfg.get("pnpm"):
        require(auto and trusted, "review pnpm scripts and enable trustProject before installation")
        node = json.loads(git(root, "show", "HEAD:package.json"))
        pm = node.get("packageManager", "")
        match = re.fullmatch(r"pnpm@(\d+\.\d+\.\d+)(?:\+.+)?", pm)
        require(not pm or match, "conflicting or unpinned packageManager")
        if match:
            require(cfg["tools"].setdefault("pnpm", match[1]) == match[1], "pnpm version conflict")
        for file in (".node-version", ".nvmrc"):
            if file in files:
                version = normalize("node", git(root, "show", "HEAD:" + file))
                if re.fullmatch(r"\d+\.\d+\.\d+", version):
                    require(cfg["tools"].setdefault("node", version) == version, "Node version conflict")
                else:
                    require("node" in cfg["tools"], "pin a compatible exact Node version for " + file)
        for tool in ("node", "pnpm"):
            actual = version_of(tool, root, os.environ)
            require(cfg["tools"].setdefault(tool, actual) == actual, tool + " version mismatch")
        cfg["managedPaths"] = sorted(
            set(cfg.get("managedPaths", []))
            | {str(Path(f).parent / "node_modules") for f in files if Path(f).name == "package.json"}
        )
    return cfg


class CommandFailure(ValueError):
    """Persist only allowlisted diagnostics. Raw output goes to the local caller."""

    def __init__(self, message, kind, exit_code=None):
        super().__init__(message)
        self.details = {"kind": kind, "exitCode": exit_code, "summary": message}


def process(argv, root, env, timeout, capture=False, output=None):
    proc = subprocess.Popen(
        argv,
        pass_fds=child_fds.get(),
        cwd=root,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE if capture else output or sys.stderr,
        stderr=subprocess.STDOUT if output else None,
        start_new_session=os.name == "posix",
    )
    try:
        stdout, _ = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        if os.name == "posix":
            os.killpg(proc.pid, signal.SIGKILL)
        else:
            proc.kill()
        proc.wait()
        raise CommandFailure("command timed out, verify child processes before resuming", "timeout")
    if proc.returncode:
        kind = "signal" if proc.returncode < 0 else "exit"
        raise CommandFailure(f"command exited {proc.returncode}", kind, proc.returncode)
    return stdout


def diagnostic(output, root, node_test=False):
    """Keep test identity and assertions. Ignore only known runner timing fields."""
    signature = hashlib.sha256()
    label = None
    location = os.fsencode(root)
    tap_header = False
    output.seek(0)
    for line in iter(lambda: output.readline(65536), b""):
        line = line.replace(location, b"<checkout>")
        if node_test:
            duration = tap_header and re.fullmatch(rb" +duration_ms: [\d.]+\s*", line)
            tap_header = line.strip() == b"---"
            if duration or re.fullmatch(rb"(?:#|\xe2\x84\xb9) duration_ms [\d.]+\s*", line):
                continue
            # Node's spec reporter repeats the failing title after the summary.
            if line.lstrip().startswith(("✔ ".encode(), "✖ ".encode(), "﹣ ".encode())):
                line = re.sub(rb" \([\d.]+ms\)(?=\s*(?:# (?:SKIP|TODO)|$))", b"", line)
        signature.update(re.sub(rb"^Ran (\d+) tests? in [\d.]+s\s*$", rb"Ran \1 tests", line))
        for marker in (b"ModuleNotFoundError", b"ImportError", b"Cannot find module", b"FileNotFoundError"):
            if marker in line:
                label = marker.decode()
                break
        if not label and b"AssertionError" in line:
            label = "AssertionError"
    return signature.hexdigest(), label


def empty_node_suite(output):
    # Only trust the terminal TAP/spec summary. User logs can include "# tests 0".
    output.seek(max(0, output.tell() - 1024))
    return re.search(
        rb"(?m)^(#|\xe2\x84\xb9) tests 0\r?\n\1 suites \d+\r?\n\1 pass \d+\r?\n\1 fail \d+\r?\n"
        rb"(?:\1 (?:cancelled|skipped|todo) \d+\r?\n)*\1 duration_ms [\d.]+\s*\Z",
        output.read(),
    )


def run_command(argv, root, env, timeout, stage, index):
    node_test = Path(argv[0]).name in ("node", "node.exe") and "--test" in argv
    # Use an anonymous spool so large build/test output never accumulates in memory.
    with tempfile.TemporaryFile() as output:
        passed = False
        try:
            process(argv, root, env, timeout, output=output)
            if node_test and empty_node_suite(output):
                raise CommandFailure("node --test executed zero tests", "validation")
            passed = True
        except (CommandFailure, OSError) as error:
            exc = (
                error
                if isinstance(error, CommandFailure)
                else CommandFailure("cannot start command", "spawn")
            )
            signature, label = diagnostic(output, root, node_test)
            exc.details.update(
                stage=stage, commandIndex=index, commandDigest=digest(argv), outputDigest=signature
            )
            if label:
                exc.details["summary"] = label
                if label != "AssertionError" and exc.details["kind"] == "exit":
                    exc.details["kind"] = "dependency"
            raise exc
        finally:
            if passed and compact_output.get():
                if "AIL_TEST_COUNT" not in env:
                    print(f"{stage}[{index}] passed", file=sys.stderr)
            elif not passed and compact_output.get() == "check" and output.seek(0, os.SEEK_END) > 4096:
                # Bound presentation only. The failure signature covers the original diagnostic.
                output.seek(0)
                first = output.read(2048).decode("utf-8", "replace")
                output.seek(-2048, os.SEEK_END)
                last = output.read().decode("utf-8", "replace")
                print(first, "... omitted, if unclear rerun recheckArgv without --compact before editing ...",
                      last, sep="\n", file=sys.stderr)
            else:
                output.seek(0)
                shutil.copyfileobj(output, sys.stderr.buffer)


def version_of(tool, root, env):
    require(shutil.which(tool, path=env.get("PATH")), "missing required tool " + tool)
    return normalize(tool, process([tool, "--version"], root, env, 20, True).decode())


def variables(worker):
    path = directory(Path(worker["runtime"]))
    tmp = str(path)
    return dict(
        os.environ,
        TMPDIR=tmp,
        TEMP=tmp,
        TMP=tmp,
        NX_DAEMON="false",
        NX_CACHE_DIRECTORY=str(path / "cache"),
        NX_WORKSPACE_DATA_DIRECTORY=str(path / "data"),
        NX_SKIP_REMOTE_CACHE="true",
        NX_SKIP_NX_CACHE="true",
        AIL_WORKER=worker["id"],
        AIL_WORKTREE=worker["root"],
    )


def resolve_commands(commands, project):
    return [[part.replace("{project}", project) for part in argv] for argv in commands]


def writer_stage(cfg):
    return "focused" if cfg.get("version") == 2 else "candidate"


def check_commands(cfg, stage, project):
    if cfg.get("version") == 2 and stage in COUNTED:
        return resolve_commands(cfg.get(stage) or cfg["full"], project)
    commands = (
        cfg.get(stage) or cfg.get("integrated" if stage == "final" else "candidate") or cfg["candidate"]
    )
    return resolve_commands(commands, project)


def writer_digest(cfg, project):
    if cfg.get("version") != 2:
        return digest(cfg["candidate"])
    return digest([project, "focused", cfg])


def counted_check(argv, root, env, cfg, group, index, project, base, sha):
    """Never turn a nonzero exit into a retry. Only an explicit zero selects full."""
    tier = group if cfg.get(group) else "full"
    while True:
        with tempfile.TemporaryDirectory(dir=env["TMPDIR"]) as tmp:
            proof = Path(tmp) / "count"
            scoped = dict(env, AIL_STAGE=tier, AIL_PROJECT=project, AIL_BASE_SHA=base,
                          AIL_HEAD_SHA=sha, AIL_TEST_COUNT=str(proof))
            run_command(argv, root, scoped, cfg["timeoutSeconds"], group, index)
            require(proof.is_file() and not proof.is_symlink() and proof.stat().st_size <= 32,
                    "missing or invalid test count")
            value = proof.read_text(encoding="ascii").strip()
            require(re.fullmatch(r"[0-9]+", value), "invalid test count")
        if int(value):
            if compact_output.get():
                print(f"{group}[{index}] {tier} passed ({value} tests)", file=sys.stderr)
            return {"command": digest(argv), "tier": tier, "tests": int(value), "baseSha": base}
        require(tier != "full", "full suite executed zero tests")
        tier = "full"
        argv, = check_commands(cfg, tier, project)


def final_passed(cfg, check, sha):
    expected = cfg.get("acceptance", {})
    observed = check.get("acceptance", {})
    if cfg.get("version") == 2:
        receipts = check.get("commands", [])
        commands = [*cfg.get("verify", []), *cfg["full"], *cfg["final"]]
        if [r["command"] for r in receipts] != [digest(c) for c in resolve_commands(commands, "")]:
            return False
        full = receipts[len(cfg.get("verify", []))]
        if full.get("tier") != "full" or full.get("tests", 0) <= 0 or full.get("baseSha") != sha:
            return False
    return (
        check["sha"] == sha and check["stage"] == "final" and check["status"] == "pass"
        and observed.keys() == expected.keys()
        and all(observed[key]["command"] == digest(argv) for key, argv in expected.items())
    )


def same_failure(known, sha, failure):
    return (
        known
        and known["sha"] == sha
        and known["stage"] in ("integrated", "final")
        and failure["stage"] == "baseline"
        and known["kind"] == failure["kind"] == "exit"
        and all(known[k] == failure[k] for k in ("commandDigest", "exitCode", "outputDigest"))
    )


def marker(worker):
    return Path(worker["runtime"] + ".active")


def active_check(worker):
    path = marker(worker)
    try:
        return read(path)
    except FileNotFoundError:
        return None


def process_lock(worker):
    return lock(Path(worker["runtime"] + ".process.lock"))


def confirm_stopped(worker):
    with process_lock(worker):
        require(not marker(worker).exists(), "unconfirmed check, inspect status and supply stoppedChecks")


def run(worker, cfg, stage, project="", setup=False, dirty=False, known_failure=None, base_sha=None):
    path = marker(worker)
    with process_lock(worker) as owner, inherit_lock(owner):
        require(not path.exists(), "unconfirmed check, inspect status and supply stoppedChecks")
        atomic(path, {"id": uuid4().hex, "worker": worker["id"], "stage": stage, "root": worker["root"]})
        try:
            result = _run(worker, cfg, stage, project, setup, dirty, known_failure, base_sha)
        except (ValueError, OSError, subprocess.SubprocessError):
            path.unlink()
            raise
        path.unlink()
        return result


def _run(worker, cfg, stage, project, setup, dirty, known_failure, base_sha):
    root = Path(worker["root"])
    env = variables(worker)
    runtime = runtime_files(worker)
    expected = head(root)
    protected = cfg.get("protectedPaths", [])
    if protected:
        require(not git(root, "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv",
                        "--name-only", cfg["protectedBase"], "--", *protected), "protected input changed")
    if setup and not dirty:
        clean(root)
    for key in cfg.get("requiredEnvNames", []):
        require(env.get(key), "missing environment variable " + key)
    for tool, version in cfg["tools"].items():
        require(version_of(tool, root, env) == version, tool + " version mismatch")
    install = []
    if setup:
        if cfg.get("pnpm"):
            cmd = ["pnpm", "install", "--frozen-lockfile", "--package-import-method=clone-or-copy"]
            install.append(cmd + (["--offline"] if cfg.get("offline") else []))
        install.extend(cfg.get("bootstrap", []))
    before = managed_files(worker, setup)
    results = []
    tolerated = None
    # Prove capabilities in the prepared checkout, before even a green baseline can release it.
    probes = cfg.get("probes", {}) if stage == "baseline" else {}
    verified = {}
    gates = cfg.get("acceptance", {}) if stage == "final" else {}
    gate_names = list(gates)
    acceptance = {}
    names = list(probes)
    tiered = cfg.get("version") == 2
    groups = (
        ("bootstrap", resolve_commands(install, project)),
        ("verify", resolve_commands(cfg.get("verify", []), project)),
        ("probe", resolve_commands(list(probes.values()), project)),
        ("full", check_commands(cfg, "full", project) if tiered and stage == "final" else []),
        (stage, check_commands(cfg, stage, project)),
        ("acceptance", list(gates.values())),
    )
    for group, commands in groups:
        for index, actual in enumerate(commands, 1):
            start = time.monotonic()
            timing = {"command": digest(actual)}
            try:
                if tiered and group in COUNTED:
                    timing.update(counted_check(actual, root, env, cfg, group, index, project,
                                                base_sha or expected, expected))
                else:
                    run_command(actual, root, env, cfg["timeoutSeconds"], group, index)
            except CommandFailure as exc:
                if group == "full":
                    exc.details.update(stage="final", tier="full")
                if group == "acceptance":
                    # Reuse the persisted, SHA-bound final remediation path.
                    name = gate_names[index - 1]
                    exc.details.update(stage="final", acceptance=name)
                    exc.args = (f"acceptance {name} failed: {exc}",)
                if group == "probe":
                    name = names[index - 1]
                    exc.details["probe"] = name
                    worker["probeFailure"] = exc.details
                    exc.args = (f"probe {name} failed: {exc}",)
                if not tolerated and same_failure(known_failure, expected, exc.details):
                    tolerated = exc.details
                    results.append({"command": digest(actual), "failure": tolerated})
                    continue
                if dirty and exc.details["kind"] == "exit" and head(root) == expected:
                    record(worker, before, runtime, setup)
                raise
            timing["ms"] = round((time.monotonic() - start) * 1000)
            if group == "probe":
                verified[names[index - 1]] = timing
            elif group == "acceptance":
                acceptance[gate_names[index - 1]] = timing
            else:
                results.append(timing)
    for item in cfg.get("generated", []):
        artifact = root / item.replace("{project}", project)
        require(
            artifact.resolve() == artifact and artifact.is_file(), "missing or redirected artifact " + item
        )
    if cfg.get("pnpm"):
        require(
            (root / "node_modules").resolve() == root / "node_modules" and (root / "node_modules").is_dir(),
            "missing or redirected node_modules",
        )
        if (root / "nx.json").exists():
            process(
                [
                    "node",
                    "-e",
                    (
                        "const p=require.resolve('nx/package.json');"
                        "if (!p.startsWith(process.cwd()+require('path').sep)) process.exit(1)"
                    ),
                ],
                root,
                env,
                cfg["timeoutSeconds"],
            )
    require(head(root) == expected, "command moved HEAD")
    if not dirty:
        clean(root)
    record(worker, before, runtime, setup)
    return {
        "stage": stage,
        "sha": expected,
        "commands": results,
        **({"probes": verified} if verified else {}),
        **({"acceptance": acceptance} if acceptance else {}),
        "fingerprint": fingerprint(root),
        "status": "known_failure" if tolerated else "pass",
        "failure": tolerated,
    }
