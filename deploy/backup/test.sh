#!/bin/bash
# Offline only. Temporary keys, source database, backups and drill all live
# under one private directory on the external volume.
set -euo pipefail
here=$(cd -P -- "$(dirname -- "$0")" && pwd)
source "$here/common.sh"
source "$here/cluster.sh"
DEST=${OSSTACK_SCRATCH_ROOT:-/Volumes/AIMATE_WORK/99_SANDBOX/osstack}
enter_destination create
work=$(mktemp -d "$PWD/ob.XXXXXX")
running=''
cleanup() {
  if [[ -n $running ]]; then
    touch "$work/release"
    wait "$running" || :
  fi
  remove_cluster "$work/source" || die "Could not stop test cluster in $work"
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
export work PG_BIN OSPA_BACKUP_CONFIG="$work/config"
export PATH="$work/bin:$PG_BIN:$PATH"
mkdir "$work/bin" "$work/out"
age-keygen -o "$work/identity" 2>"$work/keygen.log"
age-keygen -y -o "$work/recipients" "$work/identity"
cat > "$OSPA_BACKUP_CONFIG" <<'CONFIG'
HOST=offline.invalid
DEST=${test_dest:-$work/out}
RECIPIENTS=$work/recipients
IDENTITY=$work/identity
CONFIG

# Accept only the production SSH/Compose invocation, replacing the transport
# with psql against the test socket. No fallback to the real ssh binary.
cat > "$work/bin/ssh" <<'SSH'
#!/bin/bash
set -euo pipefail
[[ $# == 4 && $1 == -o && $2 == BatchMode=yes && $3 == offline.invalid ]]
prefix='cd ~/osborn-pa && docker compose --env-file ./compose.env exec -T db '
[[ $4 == "$prefix"psql\ * ]]
read -ra cmd <<< "${4#"$prefix"}"
cat > "$work/request.sql"
case $mode in
  hold)
    touch "$work/started"
    until [[ -e $work/release ]]; do
      (( SECONDS < 15 )) || exit 48
      sleep 0.1
    done
    printf 'rows\tpublic.items\t3\nOSPA_DUMP\ninterrupted'
    exit 47 ;;
  corrupt)
    printf 'rows\tpublic.items\t3\nOSPA_DUMP\ninvalid archive'
    exit 0 ;;
esac
[[ $PGHOST == "$work/source" ]]
exec "$PG_BIN/psql" "${cmd[@]:1}" < "$work/request.sql"
SSH

cat > "$work/bin/pg_dump" <<'DUMP'
#!/bin/bash
set -eu
[[ $PGHOST == "$work/source" && -n $OSPA_SNAPSHOT ]]
case $mode in
  halfway)
    "$PG_BIN/pg_dump" "$@" | head -c 1024
    echo 'injected partial dump failure' >&2
    exit 41 ;;
  late)
    "$PG_BIN/pg_dump" "$@"
    echo 'injected late dump failure' >&2
    exit 42 ;;
  good)
    # A write *after* counting must not change the dump's exported snapshot.
    "$PG_BIN/psql" -Xqw -v ON_ERROR_STOP=1 -c 'DELETE FROM items WHERE id=3'
    exec "$PG_BIN/pg_dump" "$@" ;;
  *) exit 43 ;;
esac
DUMP
chmod 700 "$work/bin/"{ssh,pg_dump}
[[ $(command -v ssh) == "$work/bin/ssh" ]] || die 'Missing fake ssh'
export mode=hold
unset test_dest

expect_fail() {
  local rc=0
  "$@" >"$work/fail.log" 2>&1 || rc=$?
  (( rc != 0 )) || die "Unexpected success: $*"
}
require_log() {
  grep -Fq "$1" "$work/fail.log" || { cat "$work/fail.log" >&2; die "Expected: $1"; }
}
assert_clean() {
  [[ ! -e $work/out/.backup.lock ]] || die 'Lock left behind'
  if compgen -G "$work/out/*.partial" >/dev/null ||
     compgen -G "$work/out/.drill.*" >/dev/null; then die 'Temporary files left behind'; fi
}
assert_no_backup() {
  assert_clean
  if compgen -G "$work/out/*" >/dev/null; then die 'Failed run published files'; fi
}

absent=/Volumes/OSPA-absent-${work##*/}
[[ ! -e $absent ]] || die "Unexpected volume $absent"
expect_fail env test_dest="$absent/out" "$here/backup.sh"
require_log 'Volume not mounted'
[[ ! -e $absent && ! -e $work/request.sql ]]
ln -s "$work/out" "$work/link"
expect_fail env test_dest="$work/link/subdir" "$here/backup.sh"
require_log 'Unsafe destination'
[[ ! -e $work/out/subdir && ! -e $work/request.sql ]]
echo 'PASS unmounted volume and symlink refused before SSH'

"$here/backup.sh" > "$work/first.log" 2>&1 &
running=$!
for ((i=0; i<100; i++)); do
  [[ ! -e $work/started ]] || break
  sleep 0.1
done
[[ -e $work/started ]] || { cat "$work/first.log" >&2; die 'First run did not reach fake ssh'; }
expect_fail "$here/backup.sh"
require_log 'Backup locked'
[[ -d $work/out/.backup.lock ]]
touch "$work/release"
rc=0
wait "$running" || rc=$?
running=''
[[ $rc == 47 ]] || { cat "$work/first.log" >&2; die "Lost SSH exit status: $rc"; }
assert_no_backup
echo 'PASS concurrent run rejected, SSH failure propagated and partial removed'

mode=corrupt
expect_fail "$here/backup.sh"
require_log 'pg_restore:'
assert_no_backup
echo 'PASS invalid archive rejected even when SSH and age succeed'

# Use small encrypted fixtures for retention and monitoring only.
printf 'fixture' | age -R "$work/recipients" > "$work/fixture"
fixture_size=$(stat -f %z "$work/fixture")
fixture_sha=$(sha256 "$work/fixture")
seed() {
  local file=ospa-$1.dump.age
  cp "$work/fixture" "$file"
  printf 'time=%s\nsize=%s\nsha256=%s\nrows\tpublic.items\t3\n' \
    "$1" "$fixture_size" "$fixture_sha" > "$file.manifest"
}
mkdir "$work/retention"
(
  cd "$work/retention"
  now=$(backup_epoch ospa-20270113T120000Z.dump.age)
  seed 20250101T000000Z
  seed 20250102T000000Z
  prune_backups "$now"
  [[ -e ospa-20250102T000000Z.dump.age && ! -e ospa-20250101T000000Z.dump.age ]]
  # Jan 1 and Dec 31 belong to ISO week 2026-W53. Dec 30 12:00 is exactly 14 days old.
  keep='20270113T110000Z 20270113T100000Z 20270101T010000Z 20261231T120000Z 20261230T120000Z 20261227T230000Z 20261123T010000Z'
  drop='20261230T115959Z 20261226T120000Z 20261122T235959Z 20261116T010000Z'
  for stamp in $keep $drop; do seed "$stamp"; done
  seed 20250230T000000Z
  touch unrelated.dump.age ospa-20250102T000000Z.dump.age.partial ospa-20250103T000000Z.dump.age
  ln -s unrelated.dump.age ospa-20250104T000000Z.dump.age
  prune_backups "$now"
  for stamp in $keep 20250230T000000Z; do
    [[ -f ospa-$stamp.dump.age && -f ospa-$stamp.dump.age.manifest ]] || die "Removed $stamp"
  done
  for stamp in $drop 20250102T000000Z; do
    [[ ! -e ospa-$stamp.dump.age && ! -e ospa-$stamp.dump.age.manifest ]] || die "Kept $stamp"
  done
  [[ -f unrelated.dump.age && -f ospa-20250102T000000Z.dump.age.partial &&
     -f ospa-20250103T000000Z.dump.age && -L ospa-20250104T000000Z.dump.age ]]
)
echo 'PASS 14 days, ISO week boundaries, newest good, unrelated and incomplete files'

mkdir "$work/status"
(
  cd "$work/status"
  export test_dest=$PWD
  old=$(date -u -v-9H "+$STAMP_FORMAT")
  seed "$old"
  seed 20220101T000000Z
  recent=$(date -u "+$STAMP_FORMAT")
  seed "$recent"
  # Same length, different SHA-256. An age file starts with an ASCII 'a'.
  printf X | dd of="ospa-$recent.dump.age" bs=1 conv=notrunc 2>/dev/null
  expect_fail "$here/restore-drill.sh" "$PWD/ospa-$recent.dump.age"
  require_log 'Invalid backup'
  require_log 'FAIL'
  rc=0
  "$here/status.sh" > "$work/fail.log" 2>&1 || rc=$?
  [[ $rc == 1 ]]
  require_log "$old.dump.age age=9h"
  "$here/status.sh" 10 > "$work/status.log" 2>&1
  printf 'rows\tpublic.items\t3\n' > actual
  compare_counts "ospa-$old.dump.age.manifest" actual >/dev/null
  printf 'rows\tpublic.items\t2\n' > actual
  expect_fail compare_counts "ospa-$old.dump.age.manifest" actual
  require_log 'expected=3 actual=2'
)
echo 'PASS status threshold, SHA-256 rejection, corrupt newest skipped, row comparison'

echo 'Starting local PostgreSQL 17 for end-to-end tests...'
mkdir "$work/source"
start_cluster "$work/source"
"$PG_BIN/psql" -Xqw -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE items (id int PRIMARY KEY, org text);
INSERT INTO items VALUES (1,'a'), (2,'b'), (3,'b');
ALTER TABLE items ENABLE ROW LEVEL SECURITY;
ALTER TABLE items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON items TO ospa_app USING (org = current_setting('app.org', true));
GRANT SELECT ON items TO ospa_app;
CREATE TABLE "Empty Table" (id int);
SQL

for mode in halfway late; do
  expect_fail "$here/backup.sh"
  require_log 'injected'
  require_log 'pg_dump failed'
  assert_no_backup
done
echo 'PASS pg_dump failures after partial and complete output rejected'

mode=good
"$here/backup.sh"
assert_clean
files=("$work/out/"*.dump.age)
[[ ${#files[@]} == 1 ]]
file=${files[0]}
verify_pair "$file"
grep -Fxq $'rows\tpublic.items\t3' "$file.manifest"
grep -Fxq $'rows\tpublic."Empty Table"\t0' "$file.manifest"
[[ $("$PG_BIN/psql" -XqAtw -c 'SELECT count(*) FROM items') == 2 ]]
"$here/status.sh"
echo 'PASS encrypted backup, manifest and write during exported snapshot'

"$here/restore-drill.sh" | tee "$work/drill.log"
grep -Fq 'public.items expected=3 actual=3' "$work/drill.log"
grep -Fq 'tables=2 mismatches=0' "$work/drill.log"
assert_clean
echo 'PASS newest drill with RLS, grants and an empty table'

# A genuine, valid second archive now has only two rows. Retain the first
# snapshot's counts and update its size and hash to test the comparison.
mkdir "$work/broken"
broken="$work/broken/${file##*/}"
"$PG_BIN/pg_dump" -Fc -w -U ospa -d ospa | age -R "$work/recipients" > "$broken"
sed -e "s/^size=.*/size=$(stat -f %z "$broken")/" \
    -e "s/^sha256=.*/sha256=$(sha256 "$broken")/" "$file.manifest" > "$broken.manifest"
expect_fail "$here/restore-drill.sh" "$broken" "$work/identity"
require_log 'public.items expected=3 actual=2'
require_log 'tables=2 mismatches=1'
require_log 'FAIL'
assert_clean
echo 'PASS explicit drill detects missing row and cleans up'
