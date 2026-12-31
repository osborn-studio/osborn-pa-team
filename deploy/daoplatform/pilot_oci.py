"""Inspect BuildKit outputs locally in CI. All input files are read without extraction."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile

from pilot_release import (DOCKER_FP, IMAGE, OLD_INDEX, REPO, RUNTIME_FP, SOURCE, TREE,
                           package, require, tag_for)

INDEX = "application/vnd.oci.image.index.v1+json"
MANIFEST = "application/vnd.oci.image.manifest.v1+json"
REF = "org.opencontainers.image.ref.name"


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def blob(root, desc):
    value = desc["digest"]
    require(re.fullmatch("sha256:[0-9a-f]{64}", value), "invalid digest")
    f = root / "blobs/sha256" / value[7:]
    require(not f.is_symlink() and f.is_file() and f.stat().st_size == desc["size"], "blob size")
    with f.open("rb") as stream:
        require(hashlib.file_digest(stream, "sha256").hexdigest() == value[7:], "blob digest")
    return f


def read_index(root, index, normalize):
    require(re.fullmatch("sha256:[0-9a-f]{64}", index) and index != OLD_INDEX, "unapproved index")
    layout = root / "index.json"
    raw = layout.read_bytes()
    doc = json.loads(raw)
    if digest(raw) == index:
        require(normalize, "unexpected readback layout")
        target = root / "blobs/sha256" / index[7:]
        if not target.exists():
            target.write_bytes(raw)
        desc = {"mediaType": INDEX, "size": len(raw), "digest": index}
    else:
        matches = [d for d in doc["manifests"] if d["digest"] == index]
        require(len(matches) == 1, "index not in OCI layout")
        desc = matches[0]
    require(desc["mediaType"] == INDEX, "expected OCI index")
    ix = json.loads(blob(root, desc).read_bytes())
    require(ix["schemaVersion"] == 2 and ix["mediaType"] == INDEX, "index format")
    if normalize:
        # Give skopeo a local name without changing any content-addressed bytes.
        named = dict(desc, annotations={REF: "pilot"})
        layout.write_text(json.dumps({"schemaVersion": 2, "manifests": [named]}))
    return ix


def runtime_config(doc, control):
    require((doc["os"], doc["architecture"]) == ("linux", "amd64"), "config platform")
    c = doc["config"]
    require(c["User"] == "node" and c["WorkingDir"] == "/app" and
            c["Cmd"] == ["node", "apps/server/dist/main.js"] and "NODE_ENV=production" in c["Env"],
            "runtime defaults")
    require(all(e.split("=", 1)[0] in {"PATH", "NODE_VERSION", "YARN_VERSION", "NODE_ENV"}
                for e in c["Env"]), "unexpected runtime environment")
    labels = c["Labels"]
    for key, expected in {"org.opencontainers.image.revision": SOURCE,
                          "org.opencontainers.image.source": "https://github.com/" + REPO,
                          "io.osborn.pa.source-tree": TREE, "io.osborn.pa.build-inputs": DOCKER_FP,
                          "io.osborn.pa.release": control}.items():
        require(labels.get(key) == expected, "source label")
    h = c["Healthcheck"]
    require(h["Test"][:3] == ["CMD", "node", "-e"] and "http://127.0.0.1:3000/healthz" in h["Test"][3]
            and [h[k] for k in ("Interval", "Timeout", "StartPeriod", "Retries")] ==
            [30_000_000_000, 5_000_000_000, 15_000_000_000, 3], "health check")


def check_files(files):
    rows = hashlib.sha256()
    raw = {k: v for k, v in files.items() if not k.endswith((".br", ".gz"))}
    for name, content in sorted(raw.items()):
        rows.update(f"{hashlib.sha256(content).hexdigest()}  {name}\n".encode())
    print("Image files", len(files), "uncompressed", len(raw), "fingerprint", rows.hexdigest(), flush=True)
    require(len(raw) == 11 and rows.hexdigest() == RUNTIME_FP, "uncompressed release differs from 1A")
    compressed = {k + suffix for k in raw if k.endswith((".mjs", ".css", ".js"))
                  and k.startswith("apps/web/") for suffix in (".br", ".gz")}
    require(len(files) == 17 and files.keys() - raw.keys() == compressed, "precompressed file set")
    for name in compressed:
        if name.endswith(".gz"):
            content = gzip.decompress(files[name])
        else:
            command = "process.stdout.write(require('node:zlib').brotliDecompressSync(require('node:fs').readFileSync(0)))"
            content = subprocess.check_output(["node", "-e", command], input=files[name], timeout=15)
        require(content == raw[name[:-3]], "compressed content mismatch")
    return rows.hexdigest()


def runtime_files(layers):
    files = {}
    production = {"fastify", "pg", "@larksuiteoapi/node-sdk"}
    for layer in layers:
        with tarfile.open(layer, "r|*") as archive:
            for m in archive:
                path = m.name.removeprefix("./").lstrip("/")
                if not path.startswith("app/"):
                    continue
                name = path[4:]
                require(".." not in name.split("/") and not name.split("/")[-1].startswith(".wh."),
                        "unexpected application deletion")
                if m.isdir():
                    require(m.mode & 1, "application directory traversal")
                    continue
                if "node_modules" in name.split("/"):
                    if name.startswith("node_modules/") and name.endswith("/package.json") and m.isfile():
                        production.discard(name[len("node_modules/"):-len("/package.json")])
                    continue
                if name in ("package-lock.json", "package.json", "apps/server/package.json",
                            "apps/cli/package.json", "apps/web/package.json", "packages/contract/package.json",
                            "packages/rules/package.json"):
                    continue
                require(name.startswith(("apps/server/dist/", "apps/web/dist/")) and m.isfile()
                        and m.mode & 4 and m.size < 16_000_000 and name not in files, "unexpected app file")
                files[name] = archive.extractfile(m).read()
    require(not production, "missing production dependency")
    return check_files(files)


def inspect(root, index, control, initial):
    ix = read_index(root, index, initial)
    platforms = ix["manifests"]
    selected = [p for p in platforms if p.get("platform") == {"os": "linux", "architecture": "amd64"}]
    require(len(selected) == 1 and len(platforms) == 2, "single amd64 plus provenance expected")
    platform = selected[0]
    for p in platforms:
        require(p["mediaType"] == MANIFEST, "manifest type")
        manifest = json.loads(blob(root, p).read_bytes())
        cfg = blob(root, manifest["config"])
        layers = [blob(root, d) for d in manifest["layers"]]
        if p == platform:
            runtime_config(json.loads(cfg.read_bytes()), control)
            config = manifest["config"]["digest"]
            runtime = runtime_files(layers)
        else:
            a = p.get("annotations", {})
            require(a.get("vnd.docker.reference.type") == "attestation-manifest" and
                    a.get("vnd.docker.reference.digest") == platform["digest"] and layers,
                    "unbound attestation")
            statements = [json.loads(layer.read_bytes()) for layer in layers]
            require(any(s["predicateType"].startswith("https://slsa.dev/provenance/") and
                        any(x["digest"].get("sha256") == platform["digest"][7:] for x in s["subject"])
                        for s in statements), "missing provenance")
    return dict(index=index, manifest=platform["digest"], config=config, runtime=runtime)


def main():
    mode, folder = sys.argv[1:]
    root = Path(folder)
    release = os.environ["GITHUB_SHA"]
    image_run = int(os.environ["GITHUB_RUN_ID"])
    tag = tag_for(image_run)
    require(tag == os.environ["PILOT_TAG"], "pilot tag")
    receipt = root / "checked.json"
    if mode == "local":
        meta = json.loads((root / "metadata.json").read_bytes())
        result = inspect(root / "image", meta["containerimage.digest"], release, True)
        # The multi-descriptor exporter may report only the index. The job also
        # verifies the actual config bytes using an independent OCI reader.
        if "containerimage.config.digest" in meta:
            require(result["config"] == meta["containerimage.config.digest"], "BuildKit config mismatch")
        receipt.write_text(json.dumps(result))
        print("PASS pre-push OCI", result["index"], result["manifest"], result["config"])
    elif mode == "registry":
        result = json.loads(receipt.read_bytes())
        index = result["index"]
        require(digest((root / "tag.json").read_bytes()) == index and
                (root / "pushed.txt").read_text().strip() == index and
                inspect(root / "mirror", index, release, False) == result, "registry readback differs")
        package(tag, index)
        result.update(source=SOURCE, source_tree=TREE, inputs=DOCKER_FP, release=release,
                      release_tree=os.environ["RELEASE_TREE"], ci=int(os.environ["RELEASE_CI"]),
                      ci_attempt=int(os.environ["CI_ATTEMPT"]), image_run=image_run,
                      image_attempt=int(os.environ["GITHUB_RUN_ATTEMPT"]), tag=tag, image=IMAGE)
        print("PA_1C_PROOF " + json.dumps(result, sort_keys=True, separators=(",", ":")))
    else:
        sys.exit("Expected local or registry")


if __name__ == "__main__":
    main()
