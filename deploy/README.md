# 在服务器部署日历验证页

使用 Linux amd64、Docker 和 Compose 2.30 以上版本（应用配置用原始格式读取）。以下命令在服务器的 Bash 中执行。先把对应提交的 deploy 目录放到家目录下的 ~/deploy。确认主分支的检查和镜像发布都已成功。

## 首次启动

用有镜像读取权限的 GitHub 用户登录，密码提示处输入有 read:packages 权限的令牌。填入完整的 40 位提交号。

```bash
set -euo pipefail
umask 077
mkdir -p ~/osborn-pa
cd ~/osborn-pa
test ! -e app.env && test ! -e db.env || exit 1
cp ~/deploy/{compose.yml,serve.json,set-secret.sh} .
chmod 700 set-secret.sh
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

飞书工作台入口填 https://完整域名/，回调地址填 https://完整域名/auth/feishu/callback。多公司时入口加 ?org=公司标识。开通 offline_access 和 calendar:calendar:readonly 权限，用长连接订阅 calendar.calendar.event.changed_v4 并发布应用。

下面以 dingmeng 为例。PUBLIC_ORIGIN 填 https://完整域名，末尾不加斜杠。ORGS 填 dingmeng，多家公司用英文逗号分隔，每家各填四项，变量名中的标识用大写。所有值直接输入一行，不加引号。

```bash
cd ~/osborn-pa
./set-secret.sh PUBLIC_ORIGIN
./set-secret.sh ORGS
./set-secret.sh ORG_DINGMENG_NAME
./set-secret.sh ORG_DINGMENG_APP_ID
./set-secret.sh ORG_DINGMENG_APP_SECRET
./set-secret.sh ORG_DINGMENG_TENANT_KEY
docker compose --env-file ./compose.env up -d
docker compose --env-file ./compose.env ps
docker compose --env-file ./compose.env exec tailscale tailscale serve status
```

确认应用和数据库均为 healthy，转发目标为 http://app:3000。妥善加密备份 app.env 和 db.env，保留原有 TOKEN_KEY。改配置后再次执行启动命令。

在已共享的电脑和手机上连接 Tailscale，从飞书打开入口，记录加载时间并核对姓名和公司。连接日历，开始订阅，修改日程并记录推送延迟。用未共享账号验证无法访问，再确认共享账号无法访问服务器其他端口。

## 升级

以下步骤适用于部署配置不变的版本。先检查新版本的数据库迁移是否兼容旧版。备份文件包含用户数据，请限制访问。

```bash
set -euo pipefail
umask 077
cd ~/osborn-pa
read -rp '新提交号：' sha
[[ $sha =~ ^[0-9a-f]{40}$ ]]
docker compose --env-file ./compose.env exec -T db pg_dump -U ospa -Fc ospa > "ospa-$(date +%Y%m%d-%H%M%S).dump"
cp compose.env compose.previous
printf 'IMAGE_TAG=%s\n' "$sha" > compose.env
docker compose --env-file ./compose.env pull app
docker compose --env-file ./compose.env up -d
docker compose --env-file ./compose.env ps
```

等待健康检查通过，再验证登录和日历推送。

## 回滚

确认数据库结构仍兼容上一个版本后执行。镜像回滚不会撤销迁移。若不兼容，先停止应用，另建数据库恢复升级前的备份并核对升级后的新增数据，再切换连接。保留数据库和 Tailscale 状态卷。

```bash
set -euo pipefail
cd ~/osborn-pa
cp compose.previous compose.env
docker compose --env-file ./compose.env up -d
docker compose --env-file ./compose.env ps
```
