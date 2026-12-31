"""Read-only verification of the reviewed public GitHub baseline, main release or isolated pilot. Does not pull or publish."""
import argparse
import json
import re
import subprocess
import sys

import pilot_release as pr

REPO, SHA, TREE, INDEX = pr.REPO, pr.MAIN, pr.MAIN_TREE, pr.OLD_INDEX
read = pr.api


def verify_pilot(values):
    control, tree, ci_id, image_run, job_id, index, manifest, config = values
    numbers = (ci_id, image_run, job_id)
    pr.require(all(re.fullmatch("[1-9][0-9]{0,17}", n) for n in numbers)
               and len(set(numbers)) == 3 and all(
                   re.fullmatch("sha256:[0-9a-f]{64}", x) for x in (index, manifest, config))
               and len({index, manifest, config, INDEX}) == 4, "invalid pilot identifiers")
    ci_id, image_run, job_id = map(int, numbers)
    pr.identity(control, tree)
    attempt = pr.ci(ci_id, pr.BRANCH, control)
    run, jobs = pr.completed_run(image_run, pr.BRANCH, control, pr.WORKFLOW)
    pr.require(len(jobs) == 1 and jobs[0]["id"] == job_id and jobs[0]["name"] == "publish"
               and "ubuntu-24.04" in jobs[0]["labels"], "unrecognized pilot job")
    expected = ["Verify public repository, private package and both CI runs",
                "Build and inspect the isolated OCI image", "Publish only the reviewed pilot tag",
                "Verify registry bytes by digest"]
    pr.require([x["name"] for x in jobs[0]["steps"] if x["name"] in expected] == expected,
               "missing or unordered release steps")
    log = pr.api(f"/actions/jobs/{job_id}/logs", raw=True)
    rows = re.findall(rb"(?m)^[0-9T:.\-Z]+ PA_1C_PROOF (\{[^\r\n]+\})\r?$", log)
    pr.require(len(rows) == 1 and json.loads(rows[0]) == {
        "source": pr.SOURCE, "source_tree": pr.TREE, "inputs": pr.DOCKER_FP, "release": control,
        "release_tree": tree, "ci": ci_id, "ci_attempt": attempt, "image_run": image_run,
        "image_attempt": run["run_attempt"], "tag": pr.tag_for(image_run), "image": pr.IMAGE,
        "index": index, "manifest": manifest, "config": config, "runtime": pr.RUNTIME_FP,
    }, "pilot receipt is missing, ambiguous or inconsistent")
    print("PASS pilot source", pr.SOURCE, pr.TREE, "CI", pr.SOURCE_CI)
    print("PASS public release", control, tree, "CI", ci_id, "image job", job_id)
    print(f"{pr.IMAGE}@{index}")
    print("linux/amd64", manifest, "config", config)
    print("Verified release evidence only. No target access, activation or Feishu acceptance implied.")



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
    pr.repository()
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
    print("PASS public GitHub main, source tree, CI, image job and recorded publication digest")
    print(f"ghcr.io/{REPO}@{index}")
    print("Registry visibility, target pull access and running-image parity require separate checks.")


if __name__ == "__main__":
    try:
        parser = argparse.ArgumentParser(description=__doc__)
        group = parser.add_mutually_exclusive_group()
        group.add_argument("--candidate", nargs=6, metavar=("SHA","TREE","INDEX","CI_RUN","IMAGE_RUN","IMAGE_JOB"))
        group.add_argument("--pilot", nargs=8, metavar=(
            "RELEASE_SHA", "RELEASE_TREE", "RELEASE_CI", "IMAGE_RUN", "IMAGE_JOB",
            "INDEX", "MANIFEST", "CONFIG"))
        args = parser.parse_args()
        if args.pilot:
            verify_pilot(args.pilot)
        else:
            verify(args.candidate)
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError):
        sys.exit("STOP GitHub verification unavailable. Check existing access and log retention.")
