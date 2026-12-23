#!/bin/bash
# Offline, including on macOS with /bin/bash 3.2.
set -euo pipefail
unset CDPATH
umask 077
deploy=$(cd "$(dirname "$0")" && pwd)/deploy.sh
root=${OSSTACK_SCRATCH_ROOT:-}
[[ -w $root ]] || root=${TMPDIR:-/tmp}/osstack
mkdir -p "$root"
work=$(mktemp -d "$root/deploy.XXXXXX")
trap 'rm -rf "$work"' EXIT
export HOME="$work/test home" PATH="$work:/bin:/usr/bin"
mkdir -p "$HOME/osborn-pa"
cd "$HOME/osborn-pa"
old=1111111111111111111111111111111111111111
new=2222222222222222222222222222222222222222
echo "IMAGE_TAG=$old" > compose.env
cat > app.env <<'ENV'
DATABASE_URL=postgresql://ospa:private-db@db:5432/ospa
ORGS=previous
ORG_BANYUAN_NAME=伴圆
ORG_BANYUAN_APP_ID=cli_test
ORG_BANYUAN_TENANT_KEY=test
ENV

cat > "$work/docker" <<'DOCKER'
#!/bin/bash
set -eu
echo "$*" >> calls
IFS== read -r key tag < compose.env
[[ $key == IMAGE_TAG && -z ${IMAGE_TAG:-} ]]
case "$*" in
  'image inspect '*) echo "id-${!#}" ;;
  *' ps -q app') echo "app-$(wc -l < starts | tr -d ' ')" ;;
  *' up -d '*) echo "$tag" >> starts; [[ $mode != upfail || $tag != 2* ]] ;;
  'inspect '*'.Config.Image'*)
    image=ghcr.io/osborn-studio/osborn-pa-team:$tag
    if [[ $mode == stale ]]; then echo "$image id-stale"; else echo "$image id-$image"; fi ;;
  'inspect '*'.State.Health'*)
    if [[ $mode == broken || $mode == fail && $tag == 2* ]] ||
       { [[ $mode == fail ]] && grep -qx ORGS=banyuan app.env; }; then
      echo unhealthy
    else
      echo healthy
    fi ;;
  'logs '*)
    echo 'private-log'
    echo '{"event":"ws.connected","org":"banyuan"}'
    if [[ $mode == offline ]]; then
      echo '{"event":"ws.reconnecting","org":"banyuan"}'
      echo '{"event":"ws.connected","org":"other"}'
    fi ;;
  *) exit 2 ;;
esac
DOCKER
printf '#!/bin/bash\nexit 0\n' > "$work/sleep"
chmod +x "$work/docker" "$work/sleep"
[[ $(command -v docker) == "$work/docker" ]]

run() {
  local expected=$1 rc=0
  export mode=$2
  shift 2
  : > calls
  : > starts
  IMAGE_TAG=stale "$deploy" "$@" > output 2>&1 || rc=$?
  if [[ $rc != "$expected" || -e .deploy.lock || $mode == invalid && -s calls ]] || grep -q private- calls output; then
    echo "FAIL $mode $* (exit $rc)" >&2
    exit 1
  fi
}

run 2 invalid
run 2 invalid org 'a.*'
run 2 invalid build ../src
run 2 invalid rehearse abcdef
run 2 invalid switch "$new" extra
run 2 invalid unknown "$new"
run 1 missing org banyuan
grep -q ORG_BANYUAN_APP_SECRET output
[[ ! -s starts ]]
echo 'ORG_BANYUAN_APP_SECRET=private-$ecret=!' >> app.env
chmod 644 app.env
cp app.env original
run 1 fail org banyuan
cmp original app.env
[[ $(wc -l < starts) -eq 2 && $(grep -c State.Health calls) -ge 2 ]]
grep -q '已回滚' output
run 1 broken org banyuan
grep -q '回滚失败' output
run 1 stale switch "$new"
[[ ! -s starts && ! -e compose.previous && $(cat compose.env) == "IMAGE_TAG=$old" ]]
echo "$new old-image-id" > .rehearsed-image
run 1 retagged switch "$new"
[[ ! -s starts && ! -e compose.previous ]]
echo "$new id-ghcr.io/osborn-studio/osborn-pa-team:$new" > .rehearsed-image
for failure in upfail fail; do
  run 1 "$failure" switch "$new"
  [[ $(cat starts) == "$new"$'\n'"$old" && $(cat compose.env) == "IMAGE_TAG=$old" ]]
  grep -q '已回滚' output
done
run 0 ok switch "$new"
[[ $(cat starts) == "$new" && $(cat compose.previous) == "IMAGE_TAG=$old" ]]
run 0 ok org banyuan
grep -qx ORGS=banyuan app.env
cmp original app.env.previous
for file in app.env app.env.previous; do [[ $(ls -ld "$file") == -rw-------* ]]; done
grep -q '已连上飞书' output
cp original app.env
run 1 offline org banyuan
grep -q '未确认飞书连接' output
grep -qx ORGS=banyuan app.env
[[ $(wc -l < starts) -eq 1 ]]
echo 'PASS deploy'
