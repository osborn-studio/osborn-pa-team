#!/bin/bash
set -euo pipefail
umask 077
export LC_ALL=en_US.UTF-8 PATH="$PATH:/opt/homebrew/bin"
for var in ${!PG@}; do unset "$var"; done
bin=/opt/homebrew/opt/postgresql@17/bin
script="$(cd "$(dirname "$0")" && pwd)/export.sh"
work=$(mktemp -d "${OSSTACK_SCRATCH_ROOT:-/Volumes/AIMATE_WORK/99_SANDBOX/osstack}/pa.XXXXXX")
data="$work/db"
cleanup() {
    if [[ -f $data/postmaster.pid ]]; then
        "$bin/pg_ctl" -D "$data" -m immediate -w stop >/dev/null || return 1
    fi
    rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
unset RECIPIENTS
export DEST="$work/out" HOME="$work"
export PGHOST="$work" PGPORT=55437 PGUSER=admin PGDATABASE=postgres
pass='T?@:%#/ +$&![]\a"b '
uri="postgresql://reader:[YOUR-PASSWORD]@${work//\//%2F}:$PGPORT"
run() { printf '%s\n' "$uri/${1:-postgres}" "$pass" | "$script"; }
reject() {
    local log rc=0
    log=$(run "${2:-postgres}" 2>&1) || rc=$?
    [[ $rc == 1 && $log == *"$1"* && $log != *"${pass% }"* && $log != *postgres*://* &&
       $log != *ROW_DATA* && $log != *TOO_OLD* ]] ||
        { echo "FAIL: expected failure ($1), exit $rc"; exit 1; }
    [[ ! -d $DEST || -z $(ls -A "$DEST") ]]
    echo "PASS $1"
}
DEST="/Volumes/pa-unmounted-$$/out" reject '目标卷未挂载'
reject '首次生成密钥'
/usr/bin/python3 -IB - "$script" <<'PY'
import errno, os, pty, signal, sys
from pathlib import Path
signal.alarm(20)
folder = Path.home()/'.config/ospa-backup'
key, pub = folder/'identity.txt', folder/'recipients.txt'
def terminal():
    pid, fd = pty.fork()
    if not pid:
        os.execv(sys.argv[1], sys.argv[1:])
    log = b''
    while '连接串（不回显）：'.encode() not in log:
        chunk = os.read(fd, 4096)
        assert chunk
        log += chunk
    os.write(fd, b'postgres://reader@localhost:6543/db\n')
    while True:
        try:
            chunk = os.read(fd, 4096)
        except OSError as exc:
            if exc.errno != errno.EIO:
                raise
            break
        if not chunk:
            break
        log += chunk
    assert os.waitpid(pid, 0)[1] == 256
    os.close(fd)
    return log.decode()
assert '另存一份' in terminal()
assert [p.stat().st_mode & 0o777 for p in (folder,key,pub)] == [0o700,0o600,0o600]
original = key.read_bytes(), pub.read_bytes()
pub.unlink()
terminal()
assert (key.read_bytes(), pub.read_bytes()) == original
pub.write_bytes(b'# keep\n' + original[1])
assert '另存一份' not in terminal() and pub.read_bytes() == b'# keep\n' + original[1]
PY
key="$work/.config/ospa-backup/identity.txt"
uri='postgresql://reader:[YOUR-PASSWORD]@localhost:6543' reject 6543

if ! "$bin/initdb" -D "$data" -U admin --no-sync --auth-local=trust --auth-host=reject >/dev/null; then
    echo '临时 PostgreSQL 17 初始化失败。若 shmget 报 Operation not permitted，沙箱禁止创建共享内存。' >&2
    exit 1
fi
printf 'local all admin trust\nlocal all all scram-sha-256\n' > "$data/pg_hba.conf"
printf "listen_addresses = ''\nunix_socket_directories = '%s'\nport = %s\n" "$work" "$PGPORT" >> "$data/postgresql.conf"
if ! "$bin/pg_ctl" -D "$data" -l "$work/server.log" -w start >/dev/null; then
    cat "$work/server.log" >&2
    echo '临时 PostgreSQL 17 启动失败，请检查沙箱是否禁止本地套接字或共享内存。' >&2
    exit 1
fi
sql() { "$bin/psql" -XqAtw -v ON_ERROR_STOP=1 "$@"; }
printf 'CREATE ROLE reader LOGIN PASSWORD $p$%s$p$;\n' "$pass" | sql
sql <<'SQL'
CREATE DATABASE empty;
CREATE DATABASE restored;
CREATE SCHEMA auth;
CREATE SCHEMA storage;
CREATE TABLE auth.users AS SELECT 1 AS id;
CREATE TABLE storage.objects AS SELECT (i%2)::text AS bucket_id, md5(i::text) AS body
    FROM generate_series(1,20000) i;
CREATE TABLE goals (id int);
CREATE TABLE calendar_events (id int);
CREATE TABLE saved_urls (id int);
CREATE TABLE content_item (id int);
ALTER TABLE goals ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA auth, storage TO reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public, auth, storage TO reader;
SQL
reject '总行数为 0' empty
sql -c 'INSERT INTO goals VALUES (1)'
[[ $(PGPASSWORD="$pass" sql -U reader -c 'SELECT count(*) FROM goals') == 0 ]]
reject RLS
sql -c 'ALTER ROLE reader BYPASSRLS; TRUNCATE goals'
reject '均为空'
sql <<'SQL'
INSERT INTO goals VALUES (1);
CREATE SCHEMA extensions;
CREATE TABLE extensions."skip*" (id int);
CREATE TABLE extensions.skip_me AS SELECT 1 AS id;
CREATE SEQUENCE extensions.private_seq;
GRANT USAGE ON SCHEMA extensions TO reader;
GRANT SELECT ON extensions.skip_me TO reader;
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (id int);
CREATE TABLE auth.schema_migrations (id int);
CREATE TABLE storage.migrations (id int);
CREATE SCHEMA planner;
CREATE TABLE planner.entries (id int);
CREATE SEQUENCE planner.ids;
REVOKE SELECT ON auth.users FROM reader;
SQL
reject 'auth.users、planner.entries、planner.ids、planner'
sql -c 'GRANT USAGE ON SCHEMA planner TO reader; GRANT SELECT ON auth.users, planner.entries TO reader'
reject '无权读取以下必需的架构、表或序列：planner.ids'
sql -c 'GRANT SELECT ON SEQUENCE planner.ids TO reader'

# Interpose only on pg_dump. Keep a real archive header even in the failure case.
export PG_BIN="$work/bin" REAL_BIN="$bin"
mkdir "$PG_BIN"
for t in psql pg_dumpall pg_restore; do ln -s "$bin/$t" "$PG_BIN/$t"; done
cat > "$PG_BIN/pg_dump" <<'SH'
#!/bin/bash
set -eu
if [[ $1 != --version ]]; then
    if [[ ${CUT:-} ]]; then
        IFS= read -r pw
        printf '%s\n' "$pw" | "$REAL_BIN/pg_dump" "$@" | head -c 131072
        printf 'TOO_OLD\n1\n2\n3\n4\n5\n6\n7\n8\n9\n' >&2
        printf 'diagnostic %s postgres://u:%s@host/db postgresql://u:pw@host/db\n' "$pw" "$pw" >&2
        printf 'DETAIL: ROW_DATA\nCONTEXT: ROW_DATA\nLINE 1: ROW_DATA\n' >&2
        exit 23
    fi
    env -i PGHOST="$PGHOST" PGPORT="$PGPORT" "$REAL_BIN/psql" -Xqw -U admin -d postgres \
        -c 'INSERT INTO goals VALUES (2)' </dev/null >/dev/null
fi
exec "$REAL_BIN/pg_dump" "$@"
SH
chmod +x "$PG_BIN/pg_dump"
CUT=1 reject 'diagnostic *** *** ***'
log=$(run 2>&1)
[[ $log == *'已排除'* && $log == *'0=10000，1=10000'* && $log != *"$pass"* ]]
echo "$log"
set -- "$DEST"/*
[[ $# == 1 && $1 != *.partial && $(stat -f %Lp "$DEST" "$1" | sort -u) == 700 ]]
cd "$1"
[[ $(stat -f %Lp * | sort -u) == 600 && $(sql -c 'SELECT count(*) FROM goals') == 2 ]]
age -d -i "$key" personal.dump.age | "$bin/pg_restore" -ew -d restored
age -d -i "$key" roles.sql.age | awk '/CREATE ROLE reader/{r=1} /PASSWORD/{bad=1} END{exit !r || bad}'
[[ $(sql -d restored -c "SELECT to_regnamespace('vault') IS NULL AND to_regclass('extensions.private_seq') IS NULL") == t ]]
sql -d restored -f "$(dirname "$script")/export-counts.sql" | /usr/bin/python3 -IB -c '
import hashlib, json, os, sys
m = json.load(open("manifest.json"))
denied, snapshot, extensions, *rows, marker, a, b, done = sys.stdin.read().splitlines()
assert denied == "[]" and done == "DONE" and json.loads(extensions) == m["extensions"]
assert marker == "BUCKETS" and m["storage"] == {"objects_by_bucket":[json.loads(a),json.loads(b)],"files_included":False}
assert set(m["excluded"]) == {"auth.schema_migrations","storage.migrations","extensions.skip*","extensions.private_seq","vault"}
assert {n:c for n,k,c in map(json.loads,rows)} == m["rows"] == {
    "extensions.skip_me":1, "planner.entries":0,
    "auth.users":1, "storage.objects":20000, "public.goals":1,
    "public.calendar_events":0, "public.saved_urls":0, "public.content_item":0}
assert m["total_rows"] == 20003 and m["server_version"].startswith("17.")
f = "personal.dump.age"
assert m["size"] == os.stat(f).st_size and m["sha256"] == hashlib.sha256(open(f,"rb").read()).hexdigest()
'
echo 'PASS first run, SCRAM, exclusions, diagnostics, snapshot, encrypted restore, storage, manifest, permissions'
