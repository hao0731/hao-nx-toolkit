"""Validate host-reported role availability and resolved external skill directories."""

import hashlib
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


class Blocked(ValueError):
    def __init__(self, missing):
        self.result = {"status": "BLOCKED", "missing": missing}
        super().__init__(json.dumps(self.result))


def inspect_skill(name, location, files):
    if not isinstance(location, str) or not Path(location).is_absolute():
        raise ValueError("supply an absolute directory")
    root = Path(location).resolve(strict=True)
    if root.is_relative_to(HERE.parents[1]):
        raise ValueError("external installation required")
    hashes = {}
    for filename in files:
        path = (root / filename).resolve(strict=True)
        if not path.is_relative_to(root) or not path.is_file():
            raise ValueError("invalid file " + filename)
        data = path.read_bytes()
        text = data.decode("utf-8-sig").replace("\r\n", "\n").strip()
        if not text:
            raise ValueError("empty " + filename)
        if filename == "SKILL.md":
            parts = re.split(r"(?m)^---\s*$", text, maxsplit=2)
            if (
                len(parts) != 3
                or parts[0]
                or not parts[2].strip()
                or not re.search(
                    r"(?m)^name:[ \t]*['\"]?" + re.escape(name) + r"['\"]?[ \t]*$",
                    parts[1],
                )
            ):
                raise ValueError("invalid skill identity or instructions")
        hashes[filename] = hashlib.sha256(data).hexdigest()
    return {"path": str(root), "hashes": hashes}


def resolve(inputs):
    spec = json.loads((HERE / "dependencies.json").read_text(encoding="utf8"))
    if spec["version"] != 1:
        raise ValueError("unsupported dependency manifest")
    if not isinstance(inputs, dict):
        inputs = {}
    agents, paths = inputs.get("agents"), inputs.get("skills")
    if not isinstance(agents, list):
        agents = []
    if not isinstance(paths, dict):
        paths = {}
    missing = {"agents": [a for a in spec["agents"] if a not in agents], "skills": {}}
    skills, optional = {}, []
    for name, files in {
        **spec["skills"],
        **{k: ["SKILL.md"] for k in spec["optional"]},
    }.items():
        try:
            skills[name] = inspect_skill(name, paths.get(name), files)
        except (OSError, ValueError, RuntimeError) as exc:
            if name in spec["optional"]:
                optional.append(name)
            else:
                missing["skills"][name] = str(exc)
    if any(missing.values()):
        raise Blocked(missing)
    return {
        "status": "READY",
        "agents": spec["agents"],
        "skills": skills,
        "optionalMissing": optional,
    }


if __name__ == "__main__":
    try:
        print(json.dumps(resolve(json.load(sys.stdin))))
    except (ValueError, OSError) as exc:
        sys.exit(str(exc))
