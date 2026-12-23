#!/bin/bash
set -euo pipefail
here=$(cd -P -- "$(dirname -- "$0")" && pwd)
source "$here/common.sh"
[[ $# == 0 ]] || die 'Usage: backup.sh'
load_config
enter_destination create
[[ -r $RECIPIENTS && -r $IDENTITY ]] || die 'Cannot read age recipients or identity'

# mkdir is atomic. Only the lock owner installs this cleanup handler.
mkdir .backup.lock 2>/dev/null || die "Backup locked: $DEST/.backup.lock"
cleanup() {
  rm -f .backup.lock/{rows,dump.partial,manifest.partial}
  rmdir .backup.lock
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

now=$(date -u +%s)
stamp=$(date -ur "$now" "+$STAMP_FORMAT")
file=ospa-$stamp.dump.age
[[ ! -e $file && ! -L $file && ! -e $file.manifest && ! -L $file.manifest ]] ||
  die "Refusing to overwrite $file"

# Keep the exporting session alive until pg_dump returns. In psql 17, a
# failing \! command sets SHELL_ERROR but doesn't itself fail the script.
dump_sql() {
  cat <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT pg_export_snapshot() AS snapshot \gset
\setenv OSPA_SNAPSHOT :snapshot
SQL
  cat "$here/counts.sql" || return 1
  cat <<'SQL'
SELECT 'OSPA_DUMP';
\! pg_dump -Fc -w -U ospa -d ospa --snapshot="$OSPA_SNAPSHOT" </dev/null
\if :SHELL_ERROR
  DO $$ BEGIN RAISE EXCEPTION 'pg_dump failed'; END; $$;
\endif
COMMIT;
SQL
}

# Strip just the textual preamble. Never put archive bytes in a shell
# variable or a file. Both psql and Docker must run without a terminal.
split_stream() {
  local line pattern=$'^rows\t[^\t]+\t[0-9]+$'
  while IFS= read -r line; do
    if [[ $line == OSPA_DUMP ]]; then
      cat
      return
    fi
    [[ $line =~ $pattern ]] || die 'Unexpected output before dump'
    printf '%s\n' "$line" >> .backup.lock/rows || return 1
  done
  die 'Missing dump header'
}

: > .backup.lock/rows
remote='cd ~/osborn-pa && docker compose --env-file ./compose.env exec -T db psql -XqAtw -v ON_ERROR_STOP=1 -U ospa -d ospa'
partial=.backup.lock/dump.partial
dump_sql | ssh -o BatchMode=yes "$HOST" "$remote" | split_stream | age -R "$RECIPIENTS" > "$partial"

# Read the entire encrypted archive and all data blocks, not just its TOC.
age -d -i "$IDENTITY" "$partial" | "$PG_BIN/pg_restore" -Fc --file=/dev/null
size=$(stat -f %z "$partial")
digest=$(sha256 "$partial")
{
  printf 'time=%s\nsize=%s\nsha256=%s\n' "$stamp" "$size" "$digest"
  cat .backup.lock/rows
} > .backup.lock/manifest.partial

# Publish the dump last so readers never observe it without its manifest.
mv .backup.lock/manifest.partial "$file.manifest"
mv "$partial" "$file"
printf 'OK %s/%s (%s bytes, sha256=%s)\n' "$DEST" "$file" "$size" "$digest"
prune_backups "$now"
