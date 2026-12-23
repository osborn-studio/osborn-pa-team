#!/bin/bash
set -euo pipefail
here=$(cd -P -- "$(dirname -- "$0")" && pwd)
source "$here/common.sh"
source "$here/cluster.sh"

cluster=''
finish() {
  local rc=$?
  if [[ -n $cluster ]]; then
    remove_cluster "$cluster" || { printf 'Cleanup failed: %s\n' "$cluster" >&2; rc=1; }
  fi
  if (( rc == 0 )); then
    printf 'PASS %s\n' "$file"
  else
    printf 'FAIL restore drill\n' >&2
  fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

[[ $# -le 2 ]] || die 'Usage: restore-drill.sh [backup.dump.age [identity-file]]'
load_config
file=${1:-}
identity=${2:-$IDENTITY}
if [[ -n $file && $file != /* ]]; then file=$PWD/$file; fi
if [[ $identity != /* ]]; then identity=$PWD/$identity; fi
enter_destination existing
if [[ -z $file ]]; then
  file=$(newest_good)
else
  backup_epoch "$file" >/dev/null && verify_pair "$file" || die "Invalid backup: $file"
fi
[[ -r $identity ]] || die "Cannot read identity: $identity"
cluster=$(mktemp -d "$PWD/.drill.XXXXXX")
start_cluster "$cluster"
age -d -i "$identity" "$file" |
  "$PG_BIN/pg_restore" -Fc --exit-on-error -w -U ospa -d ospa
"$PG_BIN/psql" -XqAtw -v ON_ERROR_STOP=1 -U ospa -d ospa \
  < "$here/counts.sql" > "$cluster/actual"

compare_counts "$file.manifest" "$cluster/actual"
