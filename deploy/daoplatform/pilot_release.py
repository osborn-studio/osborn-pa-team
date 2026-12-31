"""Checks for a single, separately approved PA Team pilot. Never deploys."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

REPO = "osborn-studio/osborn-pa-team"
RID = 1508409404
MAIN = "04a69a88c4240ec3bfefdaaa418a89bce2deed15"
MAIN_TREE = "37662ffda9786c5b312494fad2ad0e95ba3e07f1"
SOURCE = "0616e2a26b6904d0eae71b12f87e437f34330b7b"
TREE = "65ce3a28c09e94e901c2a5e72a39247801ae6fac"
SOURCE_BRANCH = "pilot/pa-feishu-1b-65ce3a28"
BRANCH = "pilot/pa-feishu-1c-0616e2a2"
WORKFLOW = ".github/workflows/pilot-image.yml"
SOURCE_CI = 52872644957
CI_WORKFLOW = 465216441
SOURCE_FP = "fce1cb966dccf94dec2640a4b939f2bd8eb7012537c2c964543b0de24e209968"
DOCKER_FP = "fac3b4f1ab55075da70ff2afeabcb8bb175a5268f726e7f8913ba43f3ee6b4a8"
RUNTIME_FP = "fc26d458ee5056e983c32d080185ccb902b136fa83f67b334f11c67f1c581884"
OLD_INDEX = "sha256:24ea6fa717fc8e5121ae8e9eb57c7da7c408cbe5a7568e331203bbdd7547a1b1"
PKG = "/orgs/osborn-studio/packages/container/osborn-pa-team"
IMAGE = "ghcr.io/" + REPO
FILES = {WORKFLOW} | {"deploy/daoplatform/" + name for name in (
    "verify-github.py", "pilot_release.py", "pilot_oci.py", "test-pilot.py", "README.md")}


def require(ok, message):
    if not ok:
        raise SystemExit("STOP " + message)


def api(path, raw=False):
    endpoint = path if path.startswith("/orgs/") else "/repos/" + REPO + path
    result = subprocess.run(
        ["gh", "api", "--hostname", "github.com", "--method", "GET", endpoint],
        env={**os.environ, "GH_PROMPT_DISABLED": "1", "GH_DEBUG": "",
             "GH_NO_UPDATE_NOTIFIER": "1", "GH_NO_EXTENSION_UPDATE_NOTIFIER": "1"},
        capture_output=True, timeout=45)
    if result.returncode:
        code = re.search(rb"HTTP (\d{3})", result.stderr)
        require(False, "GitHub GET " + endpoint.split("?")[0] + " " +
                (code[1].decode() if code else "unavailable"))
    return result.stdout if raw else json.loads(result.stdout)


def repository():
    repo = api("")
    require(repo["id"] == RID and repo["full_name"] == REPO and not repo["private"] and
            repo["visibility"] == "public" and repo["default_branch"] == "main" and
            not repo["archived"] and not repo["disabled"], "public repository identity")


def pinned(branch, sha, tree):
    tip = api("/git/ref/heads/" + branch)
    require(tip["object"]["type"] == "commit" and tip["object"]["sha"] == sha, "branch drift")
    head = api("/git/commits/" + sha)
    require(head["sha"] == sha and head["tree"]["sha"] == tree, "commit or tree drift")
    return [p["sha"] for p in head["parents"]]


def completed_run(run_id, branch, sha, path):
    run = api(f"/actions/runs/{run_id}")
    require(run["id"] == run_id and run["event"] == "push" and run["path"] == path and
            run["head_repository"]["id"] == RID and run["head_repository"]["full_name"] == REPO
            and run["head_branch"] == branch and run["head_sha"] == sha and
            run["status"] == "completed" and run["conclusion"] == "success", "workflow identity or state")
    attempt = run["run_attempt"]
    data = api(f"/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100")
    jobs = data["jobs"]
    require(0 < len(jobs) == data["total_count"] and all(
        j["run_id"] == run_id and j["head_sha"] == sha and j["run_attempt"] == attempt and
        j["status"] == "completed" and j["conclusion"] == "success" and j["runner_name"] and
        j["steps"] and all(s["conclusion"] == "success" for s in j["steps"])
        for j in jobs), "incomplete or mixed job results")
    return run, jobs


def ci(run_id, branch, sha):
    run, jobs = completed_run(run_id, branch, sha, ".github/workflows/ci.yml")
    require(run["workflow_id"] == CI_WORKFLOW and sorted(j["name"] for j in jobs) == ["verify", "windows"],
            "missing CI coverage")
    needed = {"verify": {"Run npm run typecheck", "Run npm test", "Run npm run build"},
              "windows": {"Check PowerShell launcher", "Check Git Bash launcher",
                          "Check user Path after reinstall", "Check Skill"}}
    for j in jobs:
        require(needed[j["name"]] | {"Run npm ci --ignore-scripts"} <=
                {s["name"] for s in j["steps"]}, "CI step mismatch")
    if sha == SOURCE:
        require(run_id == SOURCE_CI and run["run_attempt"] == 3, "unreviewed source CI attempt")
    return run["run_attempt"]


def identity(control, tree):
    require(all(re.fullmatch("[0-9a-f]{40}", v) for v in (control, tree))
            and control not in (MAIN, SOURCE) and tree != TREE, "invalid release identifiers")
    repository()
    pinned("main", MAIN, MAIN_TREE)
    require(pinned(SOURCE_BRANCH, SOURCE, TREE) == [MAIN], "source ancestry")
    pinned(BRANCH, control, tree)
    diff = api(f"/compare/{SOURCE}...{control}")
    require(diff["status"] == "ahead" and diff["merge_base_commit"]["sha"] == SOURCE and
            {f["filename"] for f in diff["files"]} == FILES and
            all(f["status"] in ("added", "modified") for f in diff["files"]), "unexpected pilot diff")
    ci(SOURCE_CI, SOURCE_BRANCH, SOURCE)


def await_ci(control):
    for _ in range(75):
        runs = api("/actions/workflows/ci.yml/runs?event=push&head_sha=" + control + "&per_page=100")
        found = [x for x in runs["workflow_runs"] if x["head_branch"] == BRANCH]
        require(len(found) <= 1, "ambiguous release CI")
        if found and found[0]["status"] == "completed":
            return found[0]["id"]
        time.sleep(10)
    require(False, "CI wait expired")


def package(tag, digest=None):
    pkg = api(PKG)
    require(pkg["name"] == "osborn-pa-team" and pkg["package_type"] == "container" and
            pkg["visibility"] == "private" and pkg["repository"]["id"] == RID and
            pkg["repository"]["full_name"] == REPO, "expected existing private linked package")
    matches = []
    for page in range(1, 11):
        versions = api(PKG + f"/versions?per_page=100&page={page}")
        for version in versions:
            if tag in version["metadata"]["container"]["tags"]:
                matches.append(version["name"])
        if len(versions) < 100:
            break
    else:
        require(False, "package version listing incomplete")
    if digest is None:
        require(not matches, "pilot tag already present")
    else:
        require(matches == [digest], "published tag does not match package version")
    print("PASS linked private GHCR package, pilot tag " + ("verified" if digest else "absent"), flush=True)


def tag_for(run):
    return f"pilot-{SOURCE[:12]}-{run}"


def gate():
    control = os.environ["GITHUB_SHA"]
    tree = subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], text=True).strip()
    require(os.environ["GITHUB_REF"] == "refs/heads/" + BRANCH and
            os.environ["GITHUB_REPOSITORY"] == REPO and os.environ["GITHUB_EVENT_NAME"] == "push"
            and os.environ["GITHUB_REPOSITORY_ID"] == str(RID), "wrong workflow context")
    identity(control, tree)
    tag = tag_for(int(os.environ["GITHUB_RUN_ID"]))
    package(tag)
    print("PASS pinned source, 1B CI and release-only diff. Waiting for this commit's CI.", flush=True)
    run_id = await_ci(control)
    attempt = ci(run_id, BRANCH, control)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
        print(f"ci={run_id}\nci_attempt={attempt}\ntree={tree}\ntag={tag}", file=f)
    print("PASS release CI", run_id, attempt, control, tree, flush=True)


def stage(src, out):
    def git(*args):
        return subprocess.check_output(["git", "-C", src, *args], text=True).strip()
    require(git("rev-parse", "HEAD") == SOURCE and git("rev-parse", "HEAD^{tree}") == TREE and
            not git("status", "--porcelain", "-uall"), "source checkout")
    review = src / "deploy/daoplatform/check-source.py"
    subprocess.run([sys.executable, "-B", review, "--require-clean", "--expect", SOURCE_FP],
                   cwd=src, check=True)
    import runpy
    allowed = runpy.run_path(str(review))
    exclude = [s[3:] for s in (src / ".dockerignore").read_text().splitlines() if s.startswith("**/")]
    paths = sorted(p for p in git("ls-files", "--", *allowed["SCOPE"]).splitlines()
                   if allowed["docker_input"](p, exclude))
    out.mkdir(mode=0o700)
    rows = hashlib.sha256()
    for name in paths:
        dest = out / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src / name, dest)
        dest.chmod(0o644)
        rows.update(f"{hashlib.sha256(dest.read_bytes()).hexdigest()}  {name}\n".encode())
    require(len(paths) == 115 and rows.hexdigest() == DOCKER_FP, "Docker inputs")
    print("PASS exact 1B context", SOURCE, TREE, DOCKER_FP, flush=True)


if __name__ == "__main__":
    if sys.argv[1:] == ["gate"]:
        gate()
    elif sys.argv[1:] == ["recheck"]:
        identity(os.environ["GITHUB_SHA"], os.environ["RELEASE_TREE"])
        require(ci(int(os.environ["RELEASE_CI"]), BRANCH, os.environ["GITHUB_SHA"]) ==
                int(os.environ["CI_ATTEMPT"]), "release CI attempt drift")
        require(os.environ["PILOT_TAG"] == tag_for(int(os.environ["GITHUB_RUN_ID"])) and
                os.environ["IMAGE"] == IMAGE, "image destination")
        package(os.environ["PILOT_TAG"])
    elif len(sys.argv) == 4 and sys.argv[1] == "stage":
        stage(Path(sys.argv[2]).resolve(), Path(sys.argv[3]).resolve())
    else:
        sys.exit("Expected gate or stage SOURCE_DIRECTORY EMPTY_DESTINATION")
