# 在服务器部署团队应用

使用 Linux amd64、Docker 和 Compose 2.30 以上版本（应用配置用原始格式读取）。以下命令在服务器的 Bash 中执行。先把对应提交的 deploy 目录放到 ~/deploy。已有部署先运行 `install -m 700 ~/deploy/deploy.sh ~/osborn-pa/deploy.sh`。

## 首次启动

确认主分支的检查和镜像发布已成功。用有镜像读取权限的 GitHub 用户登录，密码提示处输入有 read:packages 权限的令牌。填入完整的 40 位提交号。

```bash
set -euo pipefail
umask 077
mkdir -p ~/osborn-pa
cd ~/osborn-pa
test ! -e app.env && test ! -e db.env || exit 1
cp ~/deploy/{compose.yml,serve.json,set-secret.sh,deploy.sh} .
chmod 700 set-secret.sh deploy.sh
read -rp 'GitHub 用户名：' account
docker login ghcr.io -u "$account"
read -rp '提交号：' sha
[[ $sha =~ ^[0-9a-f]{40}$ ]]
printf 'IMAGE_TAG=%s\n' "$sha" > compose.env
password=$(openssl rand -hex 32)
printf 'POSTGRES_PASSWORD=%s\n' "$password" > db.env
printf 'DATABASE_URL=postgresql://ospa:%s@db:5432/ospa\n' "$password" > app.env
unset password
openssl rand -base64 32 | ./set-secret.sh TOKEN_KEY
chmod 600 app.env db.env
docker compose --env-file ./compose.env up -d tailscale
docker compose --env-file ./compose.env logs --tail=100 tailscale
```

在日志中找到以 https://login.tailscale.com/ 开头的登录链接，用管理员浏览器打开并授权。若还没出现，运行下面的命令等候，看到链接后按 Ctrl+C 停止查看。不要转发链接。

```bash
docker compose --env-file ./compose.env logs -f tailscale
```

在 Tailscale 后台启用 MagicDNS 和 HTTPS 证书。从设备列表复制 osborn-pa 的完整域名。只共享这个节点，在访问规则中只允许受邀用户访问该节点的 TCP 443，检查是否有更宽的授权。保持 Funnel 关闭。

以伴圆为例，飞书工作台入口填 `https://完整域名/?org=banyuan`，回调地址填 `https://完整域名/auth/feishu/callback`。开通 offline_access 和 calendar:calendar 用户权限（后者用于把安排写进飞书日历），用长连接订阅 calendar.calendar.event.changed_v4 并发布应用。

PUBLIC_ORIGIN 填 https://完整域名，末尾不加斜杠。ORGS 填 banyuan。所有值直接输入一行，不加引号。

```bash
cd ~/osborn-pa
./set-secret.sh PUBLIC_ORIGIN
./set-secret.sh ORGS
./set-secret.sh ORG_BANYUAN_NAME
./set-secret.sh ORG_BANYUAN_APP_ID
./set-secret.sh ORG_BANYUAN_APP_SECRET
./set-secret.sh ORG_BANYUAN_TENANT_KEY
docker compose --env-file ./compose.env up -d
docker compose --env-file ./compose.env ps
docker compose --env-file ./compose.env exec tailscale tailscale serve status
```

应用前面换成自己管理的反向代理时，把 `TRUSTED_PROXY` 设为代理的 IP 或所在网段。应用只采信它写入的 X-Forwarded-For，用来分别计算每个访客的命令行登录次数。代理必须覆盖访客自带的这个请求头。不设置时，所有人共用一份次数。

确认应用和数据库均为 healthy，转发目标为 http://app:3000。加密备份 app.env 和 db.env，保留原有 TOKEN_KEY。

**每家公司第一个登录的人会成为负责人，请务必让公司所有者先登录。** 在已共享的设备上连接 Tailscale，从飞书打开入口，核对姓名、公司和日历推送。确认未共享账号无法访问，共享账号也不能访问服务器其他端口。

已有部署要改为只服务伴圆，先填好上面四项 ORG_BANYUAN 配置，再运行 `./deploy.sh org banyuan`。启动失败会恢复原设置。若应用健康但未确认飞书连接，保留新设置，请核对密钥。

## 升级

部署配置不变时，先确认数据库迁移兼容旧版。把新提交的完整源码放到 `~/osborn-pa-build/<sha>/`，sha 为 40 位小写提交号。依次构建、演练、切换，上一步失败就停止。

```bash
set -euo pipefail
cd ~/osborn-pa
read -rp '新提交号：' sha
./deploy.sh build "$sha"
./deploy.sh rehearse "$sha"
./deploy.sh switch "$sha"
```

演练从备份恢复临时库，独立容器只连数据库内网，不用正式飞书凭据。备份含用户数据，只保留最新 10 份 `ospa-before-*.dump`。若重新构建了镜像，请重新演练。切换失败会自动回滚并复查健康状态。切换成功后验证登录和日历同步：设置页的「上次同步」应在一分钟内更新，应用日志里不应持续出现 `sync.failed`。

## 回滚

切换成功后如需退回上一版，先确认数据库仍兼容。镜像回滚不会撤销迁移。若不兼容，先停止应用，另建数据库恢复备份并核对升级后的新增数据，再切换连接。保留数据库和 Tailscale 状态卷。

```bash
set -euo pipefail
cd ~/osborn-pa
./deploy.sh switch "$(sed -n 's/^IMAGE_TAG=//p' compose.previous)"
```

退到 `ca52fa9` 或更早的版本后，还要删除已导入的飞书日程副本，旧版本不认识跨天的日程，日历页会报错。飞书里的原日程不受影响，重新升级后会再次导入：

```bash
docker compose --env-file ./compose.env exec -T db psql -X -U ospa ospa -c "UPDATE blocks SET deleted_at = now(), title = NULL, remote_id = NULL, url = NULL WHERE source = 'feishu' AND deleted_at IS NULL"
```

退到 `04408c6` 或更早的版本前，先停用所有对接应用。旧版本不认识这种身份，会把它们当成普通成员，只读的密钥也会变成可以写入：

```bash
docker compose --env-file ./compose.env exec -T db psql -X -U ospa ospa -c "UPDATE users SET active = false WHERE app_access IS NOT NULL"
```
