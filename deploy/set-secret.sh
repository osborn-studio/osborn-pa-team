#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 1 || ! $1 =~ ^[A-Z_][A-Z0-9_]*$ ]]; then
  echo '用法：set-secret.sh 变量名' >&2
  exit 1
fi
dir="$HOME/osborn-pa"
mkdir -p "$dir"
file="$dir/app.env"
IFS= read -r -s -p "请输入 $1 的值：" value
printf '\n' >&2
[[ -n $value && $value != *$'\r'* ]] || exit 1

tmp=$(mktemp "$dir/.app.env.XXXXXX")
trap 'rm -f "$tmp"' EXIT
if [[ -f $file ]]; then
  awk -v key="$1" 'index($0, key "=") != 1' "$file" > "$tmp"
fi
printf '%s=%s\n' "$1" "$value" >> "$tmp"
chmod 600 "$tmp"
mv -f "$tmp" "$file"
