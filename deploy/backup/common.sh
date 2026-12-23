# Shared by the Bash 3.2 entry points.
set -euo pipefail
umask 077
export LC_ALL=en_US.UTF-8
export PATH="$PATH:/opt/homebrew/bin"
unset CDPATH PGHOSTADDR PGSERVICE PGOPTIONS
PG_BIN=/opt/homebrew/opt/postgresql@17/bin
STAMP_FORMAT='%Y%m%dT%H%M%SZ'

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

load_config() {
  local config=${OSPA_BACKUP_CONFIG:-"$HOME/.config/ospa-backup/config"}
  [[ -f $config && -r $config ]] || die "Cannot read $config"
  source "$config"
  [[ -n ${HOST:-} && $HOST != -* ]] || die 'Invalid HOST'
  [[ ${RECIPIENTS:-} == /* && ${IDENTITY:-} == /* ]] || die 'Use absolute key paths'
  [[ -n ${DEST:-} ]] || die 'Missing DEST'
}

# Pin the mounted volume as cwd BEFORE creating anything. Walk the remaining
# components relative to it, refusing symlinks and paths back out of the mount.
enter_destination() {
  local mode=$1 volume component device parent_device
  local -a parts
  [[ $DEST == /Volumes/*/* && $DEST != *$'\n'* ]] || die 'Expected /Volumes/<volume>/<directory>'
  IFS=/ read -r -a parts <<< "${DEST#/Volumes/}"
  [[ ${#parts[@]} -ge 2 ]] || die 'Use a directory below the volume root'
  volume=/Volumes/${parts[0]}
  [[ -d $volume && ! -L $volume ]] && cd -P -- "$volume" || die "Volume not mounted: $volume"
  device=$(stat -f %d .)
  parent_device=$(stat -f %d /Volumes)
  [[ $PWD == "$volume" && $device != "$parent_device" ]] || die "Volume not mounted: $volume"
  for component in "${parts[@]:1}"; do
    [[ -n $component && $component != . && $component != .. && ! -L $component ]] ||
      die "Unsafe destination: $DEST"
    if [[ $mode == create && ! -d $component ]]; then mkdir -- "$component"; fi
    cd -P -- "$component" || die "Cannot open $DEST"
    [[ $(stat -f %d .) == "$device" ]] || die 'Destination crosses filesystems'
  done
}

sha256() {
  local digest
  digest=$(shasum -a 256 < "$1") || return 1
  printf '%s\n' "${digest%% *}"
}

# Require a real UTC date, not just a matching prefix. BSD date normalizes
# some impossible dates (e.g. February 30) rather than rejecting them.
backup_epoch() {
  local name=${1##*/} stamp parsed
  [[ $name =~ ^ospa-([0-9]{8}T[0-9]{6}Z)\.dump\.age$ ]] || return 1
  stamp=${BASH_REMATCH[1]}
  parsed=$(date -ju -f "$STAMP_FORMAT" "$stamp" "+$STAMP_FORMAT %s" 2>/dev/null) || return 1
  [[ ${parsed% *} == "$stamp" ]] || return 1
  printf '%s\n' "${parsed##* }"
}

verify_pair() {
  local file=$1 stamp=${1##*/} size expected actual
  [[ -f $file && ! -L $file && -s $file && -f $file.manifest && ! -L $file.manifest ]] || return 1
  size=$(stat -f %z "$file") || return 1
  stamp=${stamp#ospa-}
  expected=$(awk -F '\t' -v stamp="${stamp%.dump.age}" -v size="$size" '
    NR == 1 { if ($0 != "time=" stamp) exit 1; next }
    NR == 2 { if ($0 != "size=" size) exit 1; next }
    NR == 3 { if ($0 !~ /^sha256=[a-f0-9]+$/ || length($0) != 71) exit 1; print substr($0,8); next }
    NF != 3 || $1 != "rows" || $2 == "" || $3 !~ /^[0-9]+$/ || seen[$2]++ { exit 1 }
    END { if (NR < 3) exit 1 }
  ' "$file.manifest") || return 1
  actual=$(sha256 "$file") || return 1
  [[ $actual == "$expected" ]]
}

newest_good() {
  local i file
  local files=(ospa-????????T??????Z.dump.age)
  for ((i=${#files[@]}-1; i>=0; i--)); do
    file=${files[i]}
    backup_epoch "$file" >/dev/null || continue
    if verify_pair "$file"; then printf '%s\n' "$file"; return 0; fi
    printf 'Ignoring incomplete or corrupt backup: %s\n' "$file" >&2
  done
  die "No good backup in $DEST"
}

# Only called after publication. Monday 00:00 UTC starts each ISO week.
# The epoch began on a Thursday, so shift by three days before dividing.
prune_backups() {
  local now=$1 i file epoch week last_week='' newest=''
  local files=(ospa-????????T??????Z.dump.age)
  local this_week=$(( (now + 3*86400) / 604800 ))
  for ((i=${#files[@]}-1; i>=0; i--)); do
    file=${files[i]}
    epoch=$(backup_epoch "$file") || continue
    week=$(( (epoch + 3*86400) / 604800 ))
    # Avoid rereading every recent dump on every run.
    if (( now - epoch <= 14*86400 )) && [[ $last_week == "$week" ]]; then continue; fi
    verify_pair "$file" || continue
    if [[ -z $newest ]] || (( now - epoch <= 14*86400 )) ||
       { (( this_week - week < 8 )) && [[ $week != "$last_week" ]]; }; then
      newest=${newest:-$file}
      last_week=$week
      continue
    fi
    rm -- "$file.manifest" "$file"
  done
}

compare_counts() {
  # Compare by name, including unexpected and missing tables, even empty ones.
  awk -F '\t' '
    NR == FNR { if ($1 == "rows") expected[$2]=$3; next }
    {
      want = ($2 in expected ? expected[$2] : "missing")
      printf "%s expected=%s actual=%s\n", $2, want, $3
      if ("n" want != "n" $3) bad++
      delete expected[$2]
      tables++
    }
    END {
      for (t in expected) {
        printf "%s expected=%s actual=missing\n", t, expected[t]
        bad++; tables++
      }
      printf "tables=%d mismatches=%d\n", tables, bad
      exit (bad != 0)
    }
  ' "$1" "$2"
}
