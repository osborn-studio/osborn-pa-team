#!/bin/bash
set -euo pipefail
here=$(cd -P -- "$(dirname -- "$0")" && pwd)
source "$here/common.sh"
limit=${1-8}
[[ $# -le 1 && $limit =~ ^[0-9]{1,9}$ ]] || die 'Usage: status.sh [hours]'
load_config
enter_destination existing
file=$(newest_good)
epoch=$(backup_epoch "$file")
now=$(date -u +%s)
seconds=$((now - epoch))
(( seconds >= 0 )) || die "Backup time is in the future: $file"
printf '%s age=%dh%02dm%02ds limit=%sh\n' "$file" "$((seconds/3600))" \
  "$((seconds/60%60))" "$((seconds%60))" "$limit"
(( seconds <= 10#$limit * 3600 )) || exit 1
