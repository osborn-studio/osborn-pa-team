#!/bin/bash
# Offline review only. No dependency installs, publication, real environment or database.
set -euo pipefail
umask 077
[[ $# == 0 ]]
cd -P "$(dirname "$0")/../.."
[[ "$PWD" == /Volumes/AIMATE_WORK/* ]]
/sbin/mount | grep -Fq ' on /Volumes/AIMATE_WORK ('
scratch=${OSSTACK_SCRATCH_ROOT:-/Volumes/AIMATE_WORK/99_SANDBOX/osstack}
[[ "$scratch" == /Volumes/AIMATE_WORK/* && "$(cd -P "$scratch" && pwd)" == "$scratch" ]]
for dir in . apps/web apps/cli apps/server; do
  for f in "$dir"/.env "$dir"/.env.*; do
    if [[ -e "$f" && "$f" != */.env.example ]]; then echo 'STOP use a clean source without local runtime files'; exit 2; fi
  done
done
lab=$(mktemp -d "$scratch/pa-check.XXXXXX")
echo "Local evidence $lab"
mkdir -m 700 "$lab/home" "$lab/tmp" "$lab/home/.docker" "$lab/home/.docker/cli-plugins"
# Use an already installed Compose binary, not a Docker login or daemon.
for plugin in "$HOME/.docker/cli-plugins/docker-compose" /opt/homebrew/bin/docker-compose; do
  if [[ -x "$plugin" ]]; then ln -s "$plugin" "$lab/home/.docker/cli-plugins/docker-compose"; break; fi
done
"$HOME/.local/bin/ssd-run" /usr/bin/env -i PATH="$PATH" HOME="$lab/home" TMPDIR="$lab/tmp"   OSSTACK_SCRATCH_ROOT="$lab" OSPA_TEST_PG17_BIN=/opt/homebrew/opt/postgresql@17/bin   USER="$(id -un)" CI=1 NO_COLOR=1 npm_config_offline=true npm_config_update_notifier=false   /bin/bash -eu -o pipefail <<'CHECK' | tee "$lab/summary.log"
lab=$OSSTACK_SCRATCH_ROOT
node --version | grep '^v22\.'
"$OSPA_TEST_PG17_BIN/pg_dump" --version | grep ' 17\.'
caddy version
docker compose version
date -u +%FT%TZ
python3 -B deploy/daoplatform/check-source.py > "$lab/before.txt"
grep -E '^(INPUTS |SOURCE_SHA256 |DOCKER_INPUT_SHA256 )' "$lab/before.txt"
git diff --check HEAD
for step in typecheck test build; do
  if ! npm run "$step" >"$lab/$step.log" 2>&1; then echo "STOP $step failed"; exit 1; fi
  echo "PASS $step"
done
python3 -B - "$lab/test.log" <<'PY'
import re, sys
text = open(sys.argv[1]).read()
counts = re.findall(r"^\s*Tests\s+(\d+) passed \((\d+)\)\s*$", text, re.M)
if len(counts) != 5 or any(a != b or not int(a) for a,b in counts):
    sys.exit("STOP missing suite, skipped test or different reporter")
print("PASS all five suites", sum(int(a) for a,b in counts))
PY
for file in apps/server/dist/{main,verify}.js apps/web/dist/index.html apps/cli/dist/ospa.mjs; do test -s "$file"; done
if node apps/server/dist/verify.js >"$lab/empty-verify.log" 2>&1; then echo 'STOP empty restore accepted'; exit 1; fi
grep -q '^STOP restore not verified' "$lab/empty-verify.log"
echo 'PASS compiled verifier refused empty configuration'
/bin/bash deploy/deploy.test.sh
node deploy/daoplatform/test-pa-compare.mjs
/bin/bash deploy/daoplatform/test-pg17-recovery.sh
python3 -B deploy/daoplatform/check.py
python3 -B deploy/daoplatform/check-source.py > "$lab/after.txt"
cmp "$lab/before.txt" "$lab/after.txt"
date -u +%FT%TZ
echo 'PASS local candidate only. HOLD production and real-client acceptance.'
CHECK
