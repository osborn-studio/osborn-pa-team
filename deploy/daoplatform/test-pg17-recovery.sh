#!/bin/bash
# Offline macOS drill. No runtime files, TCP listeners, authentication secrets or live services.
# Run with ~/.local/bin/ssd-run /bin/bash deploy/daoplatform/test-pg17-recovery.sh
set -euo pipefail
[[ $# == 0 ]]
/sbin/mount | grep -Fq ' on /Volumes/AIMATE_WORK (' || exit 69
scratch=${OSSTACK_SCRATCH_ROOT:-/Volumes/AIMATE_WORK/99_SANDBOX/osstack}
[[ "$scratch" == /Volumes/AIMATE_WORK/* && "$(cd -P "$scratch" && pwd)" == "$scratch" ]]
here=$(cd -P -- "$(dirname -- "$0")" && pwd)
# Discard all user PostgreSQL parameters including service files, hostaddr and options.
exec /usr/bin/env -i PATH="/opt/homebrew/opt/postgresql@17/bin:$(dirname "$(command -v node)"):/usr/bin:/bin" \
  LC_ALL=C scratch="$scratch" here="$here" /bin/bash -eu -o pipefail <<'DRILL'
umask 077
[[ $(postgres --version) == *" 17."* ]]
lab=$(mktemp -d "$scratch/pa-db.XXXXXX")
export HOME="$lab" TMPDIR="$lab" PGPORT=55432 PGCONNECT_TIMEOUT=3 PGSERVICEFILE="$lab/services"
cd "$lab"
cleanup() {
  for cluster in source target; do
    if [[ -f "$lab/$cluster/postmaster.pid" ]]; then
      pg_ctl -D "$lab/$cluster" -m fast -w -t 15 stop >/dev/null || exit 1
    fi
  done
  cd "$scratch"
  [[ "$lab" == "$scratch"/pa-db.?????? ]] && rm -rf -- "$lab"
}
trap cleanup EXIT
trap 'exit 1' INT HUP TERM
for cluster in source target; do
  dir="$lab/$cluster"
  initdb -D "$dir" --no-locale -E UTF8 --auth-local=peer --auth-host=reject --no-sync > "$lab/$cluster-init.log"
  cat >> "$dir/postgresql.conf" <<'CONF'
listen_addresses = ''
unix_socket_directories = '.'
unix_socket_permissions = 0700
port = 55432
max_connections = 10
shared_buffers = '16MB'
CONF
  pg_ctl -D "$dir" -l "$lab/$cluster.log" -w -t 15 start >/dev/null
  [[ $(psql -XqAtw -h "$dir" -d postgres -c "SELECT current_setting('listen_addresses')='' AND inet_server_addr() IS NULL") == t ]]
  createdb -w -h "$dir" -T template0 pa
  printf '[%s]\nhost=%s\nport=%s\ndbname=pa\n' "$cluster" "$dir" "$PGPORT" >> "$PGSERVICEFILE"
done
createdb -w -h "$lab/source" -T template0 recovered
printf '[recovered]\nhost=%s/source\nport=%s\ndbname=recovered\n' "$lab" "$PGPORT" >> "$PGSERVICEFILE"
printf '[alias]\nhost=%s/source\nport=%s\ndbname=pa\n' "$lab" "$PGPORT" >> "$PGSERVICEFILE"
sql() {
  local service=$1
  shift
  PGSERVICE="$service" psql -XqAtw -v ON_ERROR_STOP=1 "$@"
}
sql source -c 'CREATE TABLE schema_migrations(filename text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())'
for migration in "$here"/../../apps/server/migrations/*.sql; do
  sql source --single-transaction -f "$migration" -c "INSERT INTO schema_migrations(filename) VALUES ('${migration##*/}')"
done
sql source <<'SQL'
INSERT INTO users(org,open_id,union_id,name,role,last_login_at)
  VALUES ('enabled','fixture-open','fixture-union','fixture-name','manager',now()),
         ('disabled','fixture-other','fixture-other','fixture-name','manager',now());
INSERT INTO goals(org,ref,owner_id,title) SELECT org,'G-1',id,'fixture-goal' FROM users;
INSERT INTO tasks(org,ref,creator_id,assignee_id,title,goal_id)
  SELECT org,'T-1',owner_id,owner_id,'fixture-task',id FROM goals WHERE org='enabled';
INSERT INTO ref_counters(org,prefix,value) VALUES ('enabled','G',1),('disabled','G',1),('enabled','T',1);
INSERT INTO blocks(org,owner_id,task_id,start_at,end_at,sync)
  SELECT org,assignee_id,id,now(),now()+interval '1 hour','synced' FROM tasks;
INSERT INTO block_events(org,block_id,user_id,remote_id) SELECT org,id,owner_id,'fixture-event' FROM blocks;
INSERT INTO operations(org,user_id,key,request_hash,status,body)
  SELECT org,creator_id,'fixture-replay','x'::bytea,201,jsonb_build_object('id',id) FROM tasks;
INSERT INTO probe_events(org,event_type,has_event_id) VALUES('enabled','fixture-event',false);
SQL
# Parent role definitions are not part of a single-database archive.
sql target -c 'CREATE ROLE ospa_app NOLOGIN'
restore() {
  PGSERVICE=$1 pg_dump -w -Fc -f "$lab/$1.dump" -d "service=$1"
  pg_restore -Fc --file=/dev/null "$lab/$1.dump"
  pg_restore -Fc -w --single-transaction --exit-on-error -d "service=$2" "$lab/$1.dump"
}
check_pair() {
  local rc=0
  PA_SOURCE_SERVICE="$1" PA_RESTORE_SERVICE="$2" PA_SOURCE_ORGS=enabled PA_RESTORE_ORGS=enabled \
    node "$here/pa-compare.mjs" --compare > "$lab/report.json" || rc=$?
  node - "$rc" "$3" <<'JS'
const assert=require('node:assert/strict'),fs=require('node:fs')
const [, , rc, expected]=process.argv
const body=fs.readFileSync('report.json','utf8')
assert.doesNotMatch(body,/fixture-|[a-f0-9]{64}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}/)
const report=JSON.parse(body)
assert.equal(Object.keys(report.tableCounts).length,25)
assert.equal(report.source.stored_orgs,2)
assert.equal(report.source.configured_orgs,1)
assert.equal(rc,expected==='equal' ? '3' : '2')
assert.ok(report.attention.includes('crm_not_checked'))
if(expected==='equal') assert.deepEqual(report.differences,[])
else assert.ok(report.differences.includes(expected))
JS
}
check_pair source alias same_cluster
restore source target
check_pair source target equal
for db in source target; do
  [[ $(sql "$db" -c "BEGIN READ ONLY; SET LOCAL ROLE ospa_app; SELECT count(*) FROM users; SET LOCAL app.org='enabled'; SELECT count(*)=1 AND bool_and(org='enabled') FROM goals; ROLLBACK") == $'0\nt' ]]
done
echo "PASS $(postgres --version) isolated restore, 25 tables, same-cluster guard and tenant isolation"
# A change after activation makes a direct return to the original data unsafe.
sql target <<'SQL'
BEGIN;
UPDATE tasks SET status='done',done_at=now(),version=version+1;
INSERT INTO activity(org,actor_id,record_type,record_id,action,changes)
  SELECT org,assignee_id,'task',id,'update','[]'::jsonb FROM tasks;
INSERT INTO probe_events(org,event_type,has_event_id) VALUES('enabled','fixture-delta',false);
COMMIT;
SQL
check_pair target source content.tasks
restore target recovered
check_pair target recovered equal
[[ $(sql source -c "SELECT status='todo' AND version=1 FROM tasks") == t ]]
[[ $(sql recovered -c "SELECT status='done' AND version=2 FROM tasks") == t ]]
[[ $(sql recovered -c "SELECT last_value=2 AND is_called FROM probe_events_id_seq") == t ]]
echo 'PASS reverse restore to a new database retained the delta and left the original unchanged'
DRILL
