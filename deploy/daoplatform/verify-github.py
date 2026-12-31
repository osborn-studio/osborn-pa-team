"""Read-only verification of the reviewed GitHub baseline. Does not pull or publish."""
import argparse
import json
import os
import re
import subprocess
import sys

REPO = "osborn-studio/osborn-pa-team"
SHA = "04a69a88c4240ec3bfefdaaa418a89bce2deed15"
TREE = "37662ffda9786c5b312494fad2ad0e95ba3e07f1"
INDEX = "sha256:24ea6fa717fc8e5121ae8e9eb57c7da7c408cbe5a7568e331203bbdd7547a1b1"


def read(path, raw=False):
    data = subprocess.check_output(
        ["gh", "api", "--hostname", "github.com", "--method", "GET", "repos/" + REPO + path],
        env={**os.environ, "GH_PROMPT_DISABLED": "1", "GH_NO_UPDATE_NOTIFIER": "1",
             "GH_NO_EXTENSION_UPDATE_NOTIFIER": "1", "GH_DEBUG": ""},
        stderr=subprocess.DEVNULL, timeout=40)
    return data if raw else json.loads(data)


def verify(candidate=None):
    sha,tree,index,ci,image,job_id=SHA,TREE,INDEX,52137859278,52137859280,161219621692
    if candidate is not None:
        sha,tree,index,ci,image,job_id = candidate
        if (not all(re.fullmatch('[0-9a-f]{40}', value) for value in (sha,tree)) or
                not re.fullmatch('sha256:[0-9a-f]{64}',index) or
                not all(re.fullmatch('[1-9][0-9]{0,17}', n) for n in (ci,image,job_id)) or
                sha == SHA or tree == TREE or index == INDEX or ci == image):
            sys.exit("STOP expected a new reviewed commit, tree, image index and workflow IDs")
        ci,image,job_id=map(int,(ci,image,job_id))
    repo = read("")
    if (repo["full_name"], repo["visibility"], repo["default_branch"], repo["archived"]) != (
            REPO, "private", "main", False):
        sys.exit("STOP repository identity, visibility or default branch changed")
    main = read("/commits/main")
    if main["sha"] != sha or main["commit"]["tree"]["sha"] != tree:
        sys.exit("STOP review the new main commit, tree, CI and digest")
    for name, run_id in (("ci", ci), ("image", image)):
        run = read(f"/actions/runs/{run_id}")
        if (run["head_repository"]["full_name"], run["head_branch"], run["head_sha"],
                run["event"], run["path"], run["conclusion"]) != (
                REPO, "main", sha, "push", f".github/workflows/{name}.yml", "success"):
            sys.exit(f"STOP {name} evidence does not match the reviewed source")
    job = read(f"/actions/jobs/{job_id}")
    if (job["run_id"], job["head_sha"], job["conclusion"], job["run_attempt"]) != (
            run_id, sha, "success", run["run_attempt"]):
        sys.exit("STOP image job changed")
    log = read(f"/actions/jobs/{job_id}/logs", raw=True)
    matches = re.findall(rb'"containerimage\.digest":\s*"(sha256:[0-9a-f]{64})"', log)
    if matches != [index.encode()]:
        sys.exit("STOP image publication digest missing or changed")
    print("CANDIDATE" if candidate else "BASELINE ONLY")
    print("PASS private GitHub main, source tree, CI, image job and recorded publication digest")
    print(f"ghcr.io/{REPO}@{index}")
    print("Registry visibility, target pull access and running-image parity require separate checks.")


if __name__ == "__main__":
    try:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("--candidate", nargs=6, metavar=("SHA","TREE","INDEX","CI_RUN","IMAGE_RUN","IMAGE_JOB"))
        verify(parser.parse_args().candidate)
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError):
        sys.exit("STOP GitHub verification unavailable. Check existing access and log retention.")
