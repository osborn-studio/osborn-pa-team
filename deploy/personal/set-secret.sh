#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")"
if [[ $# != 1 || ! $1 =~ ^[A-Z][A-Z0-9_]*$ ]] || ! grep -q "^$1=" env.example; then
  echo '用法：./set-secret.sh 变量名，名称见 env.example' >&2
  exit 1
fi
file=app.env
case $1 in
  GOTRUE_*) file=auth.env ;;
  NEXT_PUBLIC_*|JOBS_ENABLED|DATA_SET) file=.env ;;
esac
[[ -f $file ]] || { echo '请先运行 ./init.sh' >&2; exit 1; }
IFS= read -rs -p "请输入 $1 的值（空行清除此项）：" value
printf '\n' >&2
[[ $value != *$'\r'* ]] || exit 1
if [[ $1 = DATA_SET ]]; then
  [[ $value =~ ^[a-z][a-z0-9-]*$ ]] || exit 1
elif [[ $file = .env ]]; then
  [[ $value =~ ^[a-z,]*$ ]] || exit 1
  [[ $1 != JOBS_ENABLED || $value = on || $value = off ]] || exit 1
fi
tmp=$(mktemp ./.setting.XXXXXX)
trap 'rm -f "$tmp"' EXIT
awk -v k="$1" 'index($0, k "=") != 1' "$file" > "$tmp"
if [[ -n $value ]]; then printf '%s=%s\n' "$1" "$value" >> "$tmp"; fi
mv -f "$tmp" "$file"
