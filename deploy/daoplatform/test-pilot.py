"""Offline negative cases for 1C. Does not call GitHub or Docker."""
import json
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

import pilot_oci as o
import pilot_release as p

verify = runpy.run_path(str(Path(__file__).with_name("verify-github.py")))["verify_pilot"]


class PilotTest(unittest.TestCase):
    def test_public_repository(self):
        repo = dict(full_name=p.REPO, id=p.RID, private=False, visibility="public",
                    default_branch="main", archived=False, disabled=False)
        with patch.object(p, "api", return_value=repo):
            p.repository()
            for k, v in [("private", True), ("visibility", "private"), ("disabled", True),
                         ("archived", True), ("id", 0), ("full_name", "example/other"),
                         ("default_branch", "test")]:
                with patch.dict(repo, {k: v}), self.assertRaises(SystemExit):
                    p.repository()

    def test_private_package_and_new_tag(self):
        pkg = dict(repository=dict(id=p.RID, full_name=p.REPO), name="osborn-pa-team",
                   package_type="container", visibility="private")
        versions = [{"name": p.OLD_INDEX, "metadata": {"container": {"tags": ["existing"]}}}]
        with patch.object(p, "api", side_effect=lambda path: pkg if path == p.PKG else versions):
            p.package("fresh")
            with self.assertRaises(SystemExit):
                p.package("existing")
            with self.assertRaises(SystemExit):
                p.package("fresh", p.OLD_INDEX)
            with patch.dict(pkg, visibility="public"), self.assertRaises(SystemExit):
                p.package("fresh")

    def test_no_mixed_attempts_or_empty_checks(self):
        run = dict(id=7, event="push", path=p.WORKFLOW, head_repository=dict(id=p.RID, full_name=p.REPO),
                   head_branch=p.BRANCH, head_sha=p.SOURCE, status="completed", conclusion="success", run_attempt=3)
        job = dict(run_id=7, head_sha=p.SOURCE, run_attempt=3, status="completed", conclusion="success",
                   runner_name="runner", steps=[dict(conclusion="success")])
        def lookup(path):
            return dict(total_count=1, jobs=[job]) if "jobs?" in path else run
        with patch.object(p, "api", side_effect=lookup):
            args = (7, p.BRANCH, p.SOURCE, p.WORKFLOW)
            p.completed_run(*args)
            for record, key, value in [(job, "run_attempt", 1), (job, "steps", []),
                                       (job, "conclusion", "failure"), (job, "runner_name", ""),
                                       (run, "head_branch", "main"), (run, "event", "pull_request"),
                                       (run, "path", "other"), (job, "steps", [dict(conclusion="skipped")])]:
                with patch.dict(record, {key: value}), self.assertRaises(SystemExit):
                    p.completed_run(*args)

    def test_receipt_exact_match(self):
        index, platform, config = ["sha256:" + v * 64 for v in "abc"]
        c, tree = "1" * 40, "2" * 40
        job = dict(name="publish", id=93, labels=["ubuntu-24.04"], steps=[{"name": s} for s in [
            "Verify public repository, private package and both CI runs",
            "Build and inspect the isolated OCI image", "Publish only the reviewed pilot tag",
            "Verify registry bytes by digest"]])
        proof = dict(source=p.SOURCE, source_tree=p.TREE, inputs=p.DOCKER_FP, release=c,
                     release_tree=tree, ci=91, ci_attempt=1, image_run=92, image_attempt=1,
                     tag=p.tag_for(92), image=p.IMAGE, index=index, manifest=platform, config=config,
                     runtime=p.RUNTIME_FP)
        args = [c, tree, "91", "92", "93", index, platform, config]
        def log():
            return ("2026-12-31T00:00:00Z PA_1C_PROOF " + json.dumps(proof) + "\n").encode()
        with patch.object(p, "identity"), patch.object(p, "ci", return_value=1), \
             patch.object(p, "completed_run", return_value=({"run_attempt": 1}, [job])), \
             patch.object(p, "api") as api:
            api.return_value = log()
            verify(args)
            for key in proof:
                with patch.dict(proof, {key: "mismatch"}), self.assertRaises(SystemExit):
                    api.return_value = log()
                    verify(args)
            for bad in (b"", log() + log()):
                api.return_value = bad
                with self.assertRaises(SystemExit):
                    verify(args)
            with self.assertRaises(SystemExit):
                verify(args[:5] + [p.OLD_INDEX, platform, config])

    def test_oci_digest_and_size(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw = b"fixture"
            desc = dict(digest=o.digest(raw), size=len(raw))
            file = root / "blobs/sha256" / desc["digest"][7:]
            file.parent.mkdir(parents=True)
            file.write_bytes(raw)
            self.assertEqual(file, o.blob(root, desc))
            for bad in (b"mutated", b"short"):
                file.write_bytes(bad)
                with self.assertRaises(SystemExit):
                    o.blob(root, desc)

    def test_invalid_runtime_files(self):
        with self.assertRaises(SystemExit):
            o.check_files({"apps/server/dist/main.js": b"unexpected"})


if __name__ == "__main__":
    import contextlib
    import io
    with contextlib.redirect_stdout(io.StringIO()):
        unittest.main()
