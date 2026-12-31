"""Offline PA Compose/ingress checks. No Docker daemon, real env file or TLS key."""
import http.client
import json
import os
from pathlib import Path
import re
import socket
import socketserver
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler

HERE = Path(__file__).resolve().parent
WEB = "pa.daoplatform.ai"
API = "pa-api.daoplatform.ai"
TASK = "00000000-0000-4000-a000-000000000001"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def compose():
    env = {name: os.environ[name] for name in ("PATH", "HOME", "DOCKER_CONFIG") if name in os.environ}
    pins = {"PA_IMAGE_DIGEST": "a" * 64, "PA_PG17_DIGEST": "b" * 64,
            "PA_CADDY_DIGEST": "c" * 64, "PA_RESTORED_VOLUME": "pa_review_restore",
            "PA_RESTORED_CLUSTER_ID": "123", "PA_APPROVED_ORG": "example", "PA_CRM_APP_USER_ID": TASK}
    args = ["docker", "compose", "--env-file", os.devnull, "--profile", "*",
            "-f", "compose.yaml", "config", "--no-env-resolution", "--format", "json"]
    missing = subprocess.run(args, cwd=HERE, env=env, capture_output=True)
    require(missing.returncode != 0, "Compose accepted unspecified runtime inputs")
    model = json.loads(subprocess.check_output(args, cwd=HERE, env={**env, **pins}))
    services = model["services"]
    networks = {"app": {"data", "web", "gateway", "feishu_egress"},
                "db": {"data"}, "verify": {"data"}, "crm-gateway": {"crm", "gateway"}}
    require(services.keys() == networks.keys(), "unexpected service")
    for name, service in services.items():
        require(service["profiles"] and "*" not in service["profiles"], name + " starts by default")
        require(set(service["networks"]) == networks[name], name + " network mismatch")
        require(not any(service.get(k) for k in ("ports", "privileged", "build", "network_mode")),
                name + " unsafe service exposure")
        require(re.fullmatch(r"[^@]+@sha256:[a-f0-9]{64}", service["image"]), name + " mutable image")
        require(service["pull_policy"] == "never" and service["restart"] == "no", name + " implicit action")
    require(services["app"]["image"] == "ghcr.io/osborn-studio/osborn-pa-team@sha256:" + pins["PA_IMAGE_DIGEST"],
            "wrong GitHub package")
    require(services["app"]["environment"]["PUBLIC_ORIGIN"] == "https://" + WEB, "origin mismatch")
    verify = services["verify"]
    require(verify["image"] == services["app"]["image"] and verify["read_only"] and
            verify["entrypoint"] == services["app"]["entrypoint"] and
            verify["command"] == ["node", "apps/server/dist/verify.js"] and verify["profiles"] == ["verify"] and
            verify["environment"] == {**services["app"]["environment"],
                                      "PGOPTIONS": "-c default_transaction_read_only=on"},
            "restore verification must remain offline and cannot start the application")
    command = services["app"]["entrypoint"]
    # Compose escapes dollar signs when serializing a model for config output.
    script = command[2].replace("$$", "$")
    require(command[:2] == ["/bin/sh", "-ec"] and
            script.endswith('test -s apps/server/dist/verify.js\nexec "$@"\n') and command[3:] == ["pa-start"] and
            services["app"]["command"] == ["node", "apps/server/dist/main.js"], "unexpected entrypoint")
    # Run the isolated environment predicate only. Never execute the startup shell.
    predicate = script.split("node -e '", 1)[1].split("'", 1)[0]
    runtime = services["app"]["environment"]
    require(runtime["EXISTING_MEMBERS_ONLY"] == "true" and runtime["RESTORED_CLUSTER_ID"] == "123" and
            runtime["PA_APPROVED_ORG"] == "example" and runtime["CRM_APP_USER_ID"] == TASK,
            "restore guard incomplete")
    good = {**runtime, "PATH": env["PATH"], "ORGS": "example",
            "LEGACY_PUBLIC_ORIGIN": "https://old.invalid", "DATABASE_URL": "postgres://ospa@db/ospa"}
    for override, valid in [({}, True), ({"DATABASE_URL": "postgresql://ospa@db:5432/ospa"}, True),
                            ({"DATABASE_URL": "postgres://ospa@source.invalid/ospa"}, False),
                            ({"DATABASE_URL": "postgres://ospa@db/ospa?host=source.invalid"}, False),
                            ({"DATABASE_URL": "postgres://wrong@db/ospa"}, False),
                            ({"ORGS": "one,two"}, False), ({"ORGS": "another"}, False),
                            ({"RESTORED_CLUSTER_ID": ""}, False), ({"RESTORED_CLUSTER_ID": "123x"}, False),
                            ({"LEGACY_PUBLIC_ORIGIN": ""}, False), ({"LEGACY_PUBLIC_ORIGIN": "https://" + WEB}, False),
                            ({"EXISTING_MEMBERS_ONLY": "false"}, False)]:
        code = subprocess.run(["node", "-e", predicate], capture_output=True, env={**good, **override}).returncode
        require(code == (0 if valid else 1), "runtime environment predicate failed")
    require(model["networks"]["crm"]["name"] == "pa_crm_private" and
            API in services["crm-gateway"]["networks"]["crm"]["aliases"], "CRM alias mismatch")
    require(all(model["networks"][k]["internal"] for k in ("data", "gateway")), "internal network changed")
    require(model["volumes"]["restored"]["external"] and
            "PG_VERSION" in services["db"]["command"][0], "unverified cluster bootstrap")
    print("PASS Compose structure, digest requirements, restore guard and network separation")


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self):
        self.server.seen.append((self.command, self.path, self.headers))
        status = 401 if self.path == "/api/me" and not (self.headers.get("Cookie") or self.headers.get("Authorization")) else 204
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()

    do_GET = do_POST = do_DELETE = do_PATCH = do_PUT = respond


def isolated_routes(filename, expected_upstream, env):
    source = HERE / filename
    if filename == "agent.routes":
        public = (HERE / "public.caddy").read_text()
        require(not re.search(r"^\s*import\s", public, re.M) and "agent.routes" not in public, "public gateway imports optional routes")
        combined = public.replace("respond @bearer 403", source.read_text() + "\n\t\trespond @bearer 403")
        source = Path(env["HOME"]) / "protected.Caddyfile"
        source.write_bytes(subprocess.check_output(["caddy", "fmt", "-"], input=combined.encode(), env=env))
    raw = subprocess.check_output(["caddy", "adapt", "--adapter", "caddyfile",
                                   "--config", str(source)], env=env)
    cfg = json.loads(raw)
    servers = cfg["apps"]["http"]["servers"]
    require(len(servers) == 1, "unexpected listeners")
    routes = next(iter(servers.values()))["routes"]
    if filename == "private.Caddyfile":
        require(cfg["admin"]["disabled"] and cfg["apps"]["tls"]["certificates"]["load_files"],
                "private gateway needs dedicated certificate and disabled admin")
    # Exercise the actual adapted handlers with Unix sockets only. No DNS, TCP,
    # provisioning, shared Caddy admin, certificate issuance or host networking.
    def localize(obj):
        if isinstance(obj, list):
            for entry in obj:
                localize(entry)
        if isinstance(obj, dict):
            if obj.get("handler") == "reverse_proxy":
                require(obj["upstreams"] == [{"dial": expected_upstream}], "wrong destination")
                obj["upstreams"] = [{"dial": "unix/up.sock"}]
            for entry in obj.values():
                localize(entry)
    localize(routes)
    server = {"listen": ["unix/in.sock"], "protocols": ["h1"],
              "automatic_https": {"disable": True}, "routes": routes}
    return {"admin": {"disabled": True, "config": {"persist": False}},
            "apps": {"http": {"servers": {"test": server}}}}


def cases(filename):
    if filename == "maintenance.caddy":
        for path in ["/", "/auth/feishu/callback?code=synthetic", "/api/me"]:
            yield "GET", path, {}, 503, 0
    elif filename == "private.Caddyfile":
        auth = {"Authorization": "Bearer synthetic", "Cookie": "ignored=synthetic"}
        yield "GET", "/healthz", {}, 204, 1
        yield "GET", "/api/members", {}, 401, 0
        for path in ["/api/members?unionId=synthetic", "/api/activity?since=1", "/api/tasks/" + TASK]:
            yield "GET", path, auth, 204, 1
        yield "PATCH", "/api/tasks/" + TASK, auth, 204, 1
        yield "POST", "/api/tasks", auth, 404, 0
        yield "POST", "/api/tasks", {**auth, "Idempotency-Key": "synthetic"}, 204, 1
        for path in ["/mcp", "/api/apps", "/api/tasks", "/api/tasks/invalid", "/auth/feishu/start"]:
            yield "GET", path, auth, 404, 0
        yield "DELETE", "/api/tasks/" + TASK, auth, 404, 0
    elif filename == "agent.routes":
        auth = {"Authorization": "Bearer ospa_synthetic", "Cookie": "ignored=synthetic"}
        consent = {"Cookie": "__Host-ospa_session=synthetic", "Origin": "https://" + WEB,
                   "Idempotency-Key": "synthetic"}
        code = "/api/cli/login/ABCD-2345"
        for path in ["/api/cli/login", "/api/cli/token"]:
            yield "POST", path, {}, 204, 1
            yield "POST", path, auth, 403, 0
        yield "GET", "/?cli=ABCD-2345", {}, 204, 1
        yield "GET", "/cli/ospa.mjs", {}, 204, 1
        yield "GET", code, {}, 404, 0
        yield "GET", code, consent, 204, 1
        for path in [code + "/approve", code + "/deny"]:
            yield "POST", path, consent, 204, 1
            yield "POST", path, {**consent, "Origin": "https://outside.invalid"}, 404, 0
            yield "POST", path, auth, 403, 0
        for method, path in [("GET", "/api/me"), ("GET", "/api/tasks"), ("POST", "/api/tasks"),
                             ("PATCH", "/api/tasks/" + TASK), ("POST", "/api/calendar/sync"),
                             ("POST", "/api/cli/logout"), ("POST", "/mcp")]:
            yield method, path, auth, 204, 1
        yield "POST", "/mcp", consent, 404, 0
        for path in ["/api/apps", "/api/cli/tokens", "/healthz", "/mcp", "/auth/feishu/start"]:
            yield "GET", path, auth, 403, 0
    else:
        for path in ["/?org=example", "/assets/main.js", "/auth/feishu/start?org=example",
                     "/auth/feishu/callback?state=synthetic&code=synthetic", "/auth/feishu/calendar"]:
            yield "GET", path, {}, 204, 1
        cookie = {"Cookie": "__Host-ospa_session=synthetic", "Origin": "https://" + WEB}
        yield "GET", "/api/me", {}, 401, 1
        yield "POST", "/auth/logout", cookie, 204, 1
        yield "GET", "/api/guide", {}, 401, 1
        yield "GET", "/api/guide", cookie, 204, 2
        yield "GET", "/api/me", {"Authorization": "Bearer synthetic"}, 403, 0
        for path in ["/mcp", "/healthz", "/cli/ospa.mjs", "/cli/ospa.mjs.gz", "/api/openapi.json"]:
            yield "GET", path, {}, 404, 0
        for path in ["/api/cli/login", "/api/cli/token", "/mcp"]:
            yield "POST", path, {}, 404, 0
        contract = (HERE.parents[1] / "packages/contract/src/endpoints.ts").read_text()
        endpoints = re.findall(r"^  '(GET|POST|PUT|PATCH|DELETE) (/api/[^']+)':", contract, re.M)
        require(len(endpoints) >= 40, "browser contract not found")
        for method, path in endpoints:
            if path.startswith("/api/cli/") and not path.startswith("/api/cli/tokens"):
                continue
            yield method, re.sub(r":\w+", TASK, path), cookie, 204, 1


def test_file(filename, expected):
    with tempfile.TemporaryDirectory(prefix="pa-") as directory:
        env = {"PATH": os.environ["PATH"], "HOME": directory, "TMPDIR": directory}
        cfg = isolated_routes(filename, expected, env)
        local = Path(directory)
        with socketserver.UnixStreamServer(str(local / "up.sock"), Fixture) as upstream:
            upstream.seen = []
            worker = threading.Thread(target=upstream.serve_forever, daemon=True)
            worker.start()
            proc = subprocess.Popen(["caddy", "run", "--config", "-"], cwd=directory, env=env,
                                    stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            try:
                proc.stdin.write(json.dumps(cfg).encode())
                proc.stdin.close()
                for _ in range(150):
                    if proc.poll() is not None:
                        raise RuntimeError(proc.stderr.read().decode()[-800:])
                    if (local / "in.sock").exists():
                        break
                    time.sleep(.02)
                host = API if filename == "private.Caddyfile" else WEB
                for i, (verb, path, headers, status, sent) in enumerate(cases(filename), 1):
                    upstream.seen.clear()
                    client = http.client.HTTPConnection(host)
                    client.sock = socket.socket(socket.AF_UNIX)
                    client.sock.settimeout(3)
                    client.sock.connect(str(local / "in.sock"))
                    client.request(verb, path, headers=headers)
                    reply = client.getresponse()
                    reply.read()
                    client.close()
                    require(reply.status == status and len(upstream.seen) == sent,
                            f"{filename} {verb} {path} returned {reply.status}, upstream calls {len(upstream.seen)}")
                    if sent:
                        method, seen, fields = upstream.seen[-1]
                        if path == "/api/guide" and status == 401:
                            require(seen == "/api/me", "guide authorization skipped")
                            continue
                        require((method, seen) == (verb, path), "request or query changed")
                        personal = filename == "agent.routes" and "Authorization" in headers
                        if personal or host == API:
                            require(fields.get("X-OSPA-Channel") == ("personal" if personal else "crm"),
                                    "wrong gateway identity constraint")
                        for key in headers:
                            value = None if (host == API or personal) and key == "Cookie" else headers[key]
                            require(fields.get(key) == value, key + " forwarding mismatch")
                print(f"PASS {filename} · {i} synthetic requests")
            finally:
                if proc.poll() is None:
                    proc.terminate()
                proc.wait(timeout=8)
                upstream.shutdown()
                worker.join(timeout=2)


if __name__ == "__main__":
    compose()
    test_file("maintenance.caddy", None)
    test_file("public.caddy", "pa-web:3000")
    test_file("agent.routes", "pa-web:3000")
    test_file("private.Caddyfile", "pa-backend:3000")
    print("Offline routing only. Real TLS, Feishu, DNS, containers and production remain untested.")
