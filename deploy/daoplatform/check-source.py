"""Read-only review of the PA Team build inputs, including approved new files.

Run with python3 -B. For a clean checkout use --require-clean --expect HEX.
Each SHA-256 covers UTF-8 lines "<sha256>  <path>\\n" sorted by path. SOURCE
includes the tests run by CI. DOCKER_INPUT applies the pinned .dockerignore
and includes both Docker control files. Neither value is a Git tree ID or
image digest. Use a clean checkout of the independently approved commit.
"""
import argparse
from fnmatch import fnmatchcase
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
SCOPE = ("apps", "packages", "package.json", "package-lock.json", "tsconfig.base.json",
         "deploy/Dockerfile", ".dockerignore")
# The reviewed 04a69a8 build paths and the following additions. Pin the name set
# separately so staging or committing an unexpected file cannot admit it.
ADDITIONS = {
    "apps/server/src/verify.ts",
    "apps/server/src/db/verify-restore.ts",
    "apps/server/test/calendar-origin.test.ts",
    "apps/server/test/feishu-agent.test.ts",
    "apps/server/test/private-pg17.ts",
    "apps/server/test/sync-peer.ts",
    "apps/server/test/sync-restart.test.ts",
    "apps/server/test/sync-restore.test.ts",
    "apps/server/test/verify-restore.test.ts",
    "apps/web/src/entry.ts",
    "apps/web/src/entry.test.tsx",
}
PATHS_SHA256 = "e052cac90ea73915e7413a711642c0f96e31782c231a113547285a0c05cfca9b"
IGNORE_SHA256 = "b12befaa3548acd24b1f3ee678a65399b61fcc14a9e4b1d6526d8b1f952bb017"
WORKSPACES = {name + "/package.json" for name in
              ("apps/server", "apps/web", "apps/cli", "packages/contract", "packages/rules")}

PATTERNS = {
    "private-host": r"(?:[\w-]+\.)+(?:ts\.net|internal|local)\b|/(?:Users|Volumes|home)/[^/]+/",
    "private-address": (r"(?<![\d.])(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01])|"
                        r"100\.(?:6[4-9]|[78]\d|9\d|1[01]\d|12[0-7]))\.\d+\.\d+(?![\d.])"),
    "credential": (r"-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:ospa_|gh[oprsu]_|github_pat_|"
                   r"sk-proj-)[\w-]{20,}|\b(?:AKIA|AKID)[A-Z0-9]{16,}|\bBearer +[\w.+/=-]{24,}"),
    "literal-secret": (r"\b(?:[\w]*(?:TOKEN|SECRET|PASSWORD|TOKEN_KEY)|access_token|appSecret)"
                       r"""\s*[:=]\s*['"][\w+/-]{16,}"""),
    "feishu-id": r"\b(?:ou_|on_|oc_|cli_)[A-Za-z0-9]{12,}",
    "database-url": r"postgres(?:ql)?://(?!/|localhost(?:/|:))",
    "database-export": r"^-- PostgreSQL database dump|^COPY .+ FROM stdin;|^-- Dumped from database",
    "url-with-password": r"""https?://[^\s/"']+:[^\s/"']+@""",
}


def git(*args):
    env = {"PATH": os.environ["PATH"], "GIT_OPTIONAL_LOCKS": "0", "GIT_ALLOW_PROTOCOL": "",
           "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
    result = subprocess.check_output(
        ["git", "-c", "core.fsmonitor=false", *args, "--", *SCOPE],
        cwd=ROOT, env=env, stderr=subprocess.DEVNULL)
    return [row.decode() for row in result.split(b"\0") if row]


def report(level, category, name):
    # Escape terminal control characters, including those in untracked names.
    if any(re.search(pattern, name, re.I) for pattern in PATTERNS.values()):
        name = "[redacted]"
    print(level, category, json.dumps(name, ensure_ascii=True))


def read_source(name):
    current = ROOT
    for part in Path(name).parts[:-1]:
        current /= part
        if not stat.S_ISDIR(current.lstat().st_mode):
            raise ValueError
    path = ROOT / name
    mode = path.lstat().st_mode
    if not stat.S_ISREG(mode) or mode & 0o111:
        raise ValueError
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        data = stream.read(2_000_001)
    if len(data) > 2_000_000 or b"\0" in data:
        raise ValueError
    return data


def findings(name, data):
    text = data.decode("utf-8")
    for category, pattern in PATTERNS.items():
        if re.search(pattern, text, re.IGNORECASE | re.MULTILINE):
            yield "STOP", category
    if name == ".dockerignore":
        if hashlib.sha256(data).hexdigest() != IGNORE_SHA256:
            yield "STOP", "review-context-filter"
    if name == "deploy/Dockerfile":
        images = re.findall(r"^\s*FROM\s+(\S+)", text, re.I | re.M)
        if not images or not re.fullmatch(r"public\.ecr\.aws/docker/library/node:22@sha256:[0-9a-f]{64}",
                                          images[0]) or images[1:] != ["base", "base"]:
            yield "STOP", "unpinned-base-image"
        if re.search(r"^(?:ENV|ARG)\s+VITE_OSPA_CLI_ORIGIN[= ]", text, re.M):
            yield "STOP", "cli-build-default"
    if name.startswith(("apps/cli/src/", "apps/cli/skill/")) and re.search(r"https?://", text):
        if name == "apps/cli/src/personal.ts":
            text = text.replace("'https://www.osbornpa.com'", "")
            yield "REVIEW", "personal-import-origin-only"
        if re.search(r"https?://", text):
            yield "STOP", "embedded-cli-origin"
    if Path(name).name == "package.json" and json.loads(text).get("private") is not True:
        yield "STOP", "package-not-private"
    if name == "package-lock.json":
        for item in json.loads(text)["packages"].values():
            target = item.get("resolved")
            if target and not (target.startswith("https://registry.npmjs.org/") or
                               (item.get("link") and target + "/package.json" in WORKSPACES)):
                yield "STOP", "unreviewed-package-source"
                break


def docker_input(name, excludes):
    # Specific to the pinned filter and reviewed path set, not a Docker parser.
    # Every excluded pattern in this filter has the form **/<component-glob>.
    if name in SCOPE:
        return True
    return name.startswith(("apps/server/", "apps/web/", "apps/cli/", "packages/")) and not any(
        fnmatchcase(part, pattern) for part in Path(name).parts for pattern in excludes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expect", help="previously reviewed SHA-256 of the build inputs")
    parser.add_argument("--require-clean", action="store_true", help="require identical HEAD, index and worktree inputs")
    args = parser.parse_args()
    head = {}
    for line in git("ls-tree", "-r", "-z", "HEAD"):
        meta, name = line.split("\t", 1)
        mode, _, oid = meta.split()
        head[name] = (mode, oid)
    index = {}
    for line in git("ls-files", "-s", "-z"):
        meta, name = line.split("\t", 1)
        mode, oid, stage = meta.split()
        if stage != "0":
            report("STOP", "unmerged", name)
            return 2
        index[name] = (mode, oid)
    approved = set(head) | ADDITIONS
    if hashlib.sha256("\0".join(sorted(approved)).encode()).hexdigest() != PATHS_SHA256:
        print("STOP unreviewed-HEAD-layout")
        return 2
    untracked = set(git("ls-files", "--others", "--exclude-standard", "-z"))
    ignored = set(git("ls-files", "--cached", "--ignored", "--exclude-standard", "-z"))
    blocked = False
    for category, paths in (
        ("not-allowlisted", (set(index) | untracked) - approved),
        ("ignored-in-index", ignored),
        ("missing-from-index", set(head) - set(index)),
        ("missing-addition", ADDITIONS - set(index) - untracked),
        ("dockerignore-override", {"deploy/Dockerfile.dockerignore"}
         if os.path.lexists(ROOT / "deploy/Dockerfile.dockerignore") else set()),
    ):
        for name in sorted(paths):
            report("STOP", category, name)
            blocked = True
    if blocked:
        return 2
    manifest = {}
    excludes = []
    staged = unstaged = 0
    for name in sorted(approved):
        try:
            data = read_source(name)
            if name == ".dockerignore":
                excludes = [line[3:] for line in data.decode().splitlines() if line.startswith("**/")]
            for level, category in findings(name, data):
                report(level, category, name)
                blocked |= level == "STOP"
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            report("STOP", "missing-special-or-invalid", name)
            return 2
        if name in untracked:
            report("REVIEW", "allowlisted-untracked", name)
        else:
            if index[name] != head.get(name):
                staged += 1
                report("REVIEW", "staged", name)
            # Compare raw bytes without Git checkout filters or refreshing the index.
            blob = hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
            if index[name] != ("100644", blob):
                unstaged += 1
                report("REVIEW", "unstaged", name)
        manifest[name] = f"{hashlib.sha256(data).hexdigest()}  {name}\n".encode()
    print(f"INPUTS files={len(approved)} staged={staged} unstaged={unstaged} untracked={len(untracked)}")
    if blocked:
        return 2
    digest = hashlib.sha256(b"".join(manifest.values())).hexdigest()
    docker = [row for name, row in manifest.items() if docker_input(name, excludes)]
    print("SOURCE_SHA256", digest)
    print("DOCKER_INPUT_SHA256", hashlib.sha256(b"".join(docker)).hexdigest(), f"files={len(docker)}")
    if args.expect is not None and digest != args.expect:
        print("STOP fingerprint-mismatch")
        return 2
    if args.require_clean and (staged or unstaged or untracked):
        print("STOP uncommitted-inputs")
        return 2
    print("REVIEW source-only (excludes ignored files, runtime inputs, history, image and release approval)")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.SubprocessError):
        sys.exit("STOP cannot-read-local-git-metadata")
