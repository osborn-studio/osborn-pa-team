# 个人版迁到 osbornpa

> 状态（2026-12-23）：**未部署。** 2026-12-23 决定个人版先留在 Vercel 和 Supabase，见 `docs/design/2026-12-23-personal-edition-decision.md`。目前只做过离线检查，没有在 Docker 里运行过，也没有恢复过真实数据。
>
> 已知缺口：导出工具允许跳过无权读取的 `auth.schema_migrations` 和 `storage.migrations`，而 `restore.sh` 缺少它们就会停止。拿到第一份真实导出后先核对 `manifest.json` 的 `excluded`，再决定怎么处理。
>
> 地址写死为 DM server 的 Tailscale 域名。改放新加坡时，要换成公网域名和证书，并重新检查登录、上传和回调的暴露面。

唯一入口为 <https://osbornpa.tailb3422a.ts.net>。独立项目 `osborn-pa-personal`，无宿主机端口。Tailscale Serve 终止 HTTPS，Nginx 把 /auth/v1、/rest/v1、/storage/v1 转给本地 Supabase 组件，其余交给 Next.js。Postgres 只在内部网络。无需 sudo。

先看 [依赖和调用方清单](INVENTORY.md)。**先演练，切换前停旧写入并重新导出**。试运行保持 JOBS_ENABLED=off，不接生产消费者、不填付费或消息密钥。这个开关只管原 Vercel 定时任务，管不到手工请求、用户操作、Mac 和 Brain。旧站、备份及原密钥保留至验收结束。

## 1　准备文件和备份（Mac，仓库根目录）

按 [EXPORT.md](EXPORT.md) 用 PostgreSQL 17 客户端做完整导出。单独保存 Storage 的对象文件，保留桶名及相对路径，核对文件数和校验和。参考 [Supabase 对象迁移说明](https://supabase.com/docs/guides/self-hosting/copy-from-platform-s3)。确认原管理员可用邮箱密码登录；只靠 OAuth 的账号需提前设密码或先配新回调。

以下用 Bash，HOST 填已验证主机指纹、可用密钥登录的 SSH 别名。目标目录首次应不存在。只传指定文件，不上传密钥、归档、开发环境配置或已安装依赖。锁文件唯一的非 npm 下载是 SheetJS，直接取这台 Mac 上 npm 缓存中的原包并校验；缓存缺失时从可信构建缓存取得同一 SHA-512 的包再继续。

```bash
set -euo pipefail
read -rp 'SSH 主机别名 ' HOST
P=/Volumes/AIMATE_WORK/99_SANDBOX/osborn-pa-personal
test "$(cat "$P/REVISION")" = 8ff12c97264bd521714c92df063db4df80580d5a
xlsx=$(python3 - "$P/src/package-lock.json" "$(npm config get cache)" <<'PY'
import base64, hashlib, json, pathlib, sys
v = json.load(open(sys.argv[1]))['packages']['node_modules/xlsx']
h = base64.b64decode(v['integrity'].split('-')[1]).hex()
f = pathlib.Path(sys.argv[2])/'_cacache/content-v2/sha512'/h[:2]/h[2:4]/h[4:]
if hashlib.sha512(f.read_bytes()).hexdigest() != h: sys.exit('SheetJS 校验失败')
print(f)
PY
)
ssh "$HOST" 'umask 077 && mkdir ~/osborn-pa-personal'
COPYFILE_DISABLE=1 tar -C deploy/personal -cf - .dockerignore compose.yml Dockerfile patches \
  init.sh set-secret.sh smoke.sh env.example gateway.conf scheduler.mjs serve.json \
  | ssh "$HOST" 'cd ~/osborn-pa-personal && tar xf -'
COPYFILE_DISABLE=1 tar -C "$P" -cf - REVISION src/package{,-lock}.json src/packages \
  src/apps/knowledge-mcp src/apps/web/{app,components,data,i18n,lib,messages,public,vendor,package.json,next.config.js,proxy.js,vercel.json} \
  | ssh "$HOST" 'cd ~/osborn-pa-personal && tar xf -'
scp "$xlsx" "$HOST:osborn-pa-personal/src/apps/web/vendor/xlsx-0.20.3.tgz"
```

补丁只在镜像里应用。xlsx.patch 保持原版本和完整性值。origin.patch 让服务器走内网别名 osbornpa，和浏览器共享 sb-osbornpa-auth-token，修正书签和 webhook 自调用；[Next 自定义入口](https://nextjs.org/docs/app/guides/custom-server) 用对外域名和 443 重建请求 URL，避免同源校验或跳转落到容器地址。storage.patch 让 Service Worker 跳过同源认证和数据 API，阅读器显示旧项目的 article-images 时改读本机，保留原文和哈希。

## 2　初始化（服务器）

需要 Python 3、Docker Engine 和 Compose 2.30+（raw env_file），能访问 public.ecr.aws、ghcr.io 和 registry.npmjs.org。先启用 tailnet 的 MagicDNS、HTTPS 证书，ACL 只授权指定设备访问此节点 TCP 443。关闭 Funnel，检查无更宽泛的允许规则。

```bash
set -euo pipefail
cd ~/osborn-pa-personal
chmod 700 init.sh set-secret.sh smoke.sh
./init.sh
./set-secret.sh OWNER_USER_ID
docker compose config --quiet
docker compose pull --ignore-buildable
docker compose build app
docker compose up -d --wait db
```

OWNER_USER_ID 填原管理员的 auth.users.id。init.sh 只生成一次，JWT 签名密钥、10 年有效的 anon/service_role JWT、数据库口令及 CRON_SECRET 在 .env，其他输入分别存 app.env 和 auth.env，均 0600。加密备份这三个文件，避免显示完整 compose config、inspect 或构建参数。密钥到期前成组轮换并重建 app。清空配置时不要删除 .env。

## 3　恢复（Mac）

只恢复可信导出，归档内 SQL 以数据库管理员执行。先核对 manifest.json 的 excluded 字段。被排除的对象无法恢复；缺少 auth.schema_migrations 或 storage.migrations 时脚本拒绝继续，须用能读取这两张表的账号重新导出，避免重放未知版本的迁移。目标只启动 db，personal 库必须不存在。私钥通过标准输入交给 Mac 的 age，仅解密后的归档通过 SSH 管道送到 pg_restore。脚本旁须有同版 export-counts.sql。

```bash
read -rp '导出目录绝对路径 ' EXPORT_DIR
read -rp 'age 身份文件绝对路径 ' IDENTITY
./deploy/personal/restore.sh "$HOST" "$EXPORT_DIR" < "$IDENTITY"
```

脚本校验 SHA-256、版本和扩展，在同一 PG17 集群从 template0 创建独立库，避开镜像初始化的 auth/storage 和默认授权。保留归档的属主、ACL、RLS、函数、触发器和迁移记录；仅按名补 NOLOGIN 角色，不复用旧口令、复制订阅或特权。pg_cron 保持关闭。逐表及总数一致、权限检查通过才配置服务口令并启动 GoTrue 向前迁移，Storage 在下一步启动。参见 [pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html) 和 [Supabase 版本差异](https://supabase.com/docs/guides/self-hosting/restore-from-platform)。

**出现 FAIL 就停**。检查扩展版本、角色、迁移及镜像兼容性，缺失的托管扩展或新版表必须先解决。不要忽略错误、重跑全套业务迁移或覆盖现有库。换空卷重试见第 6 步。签名密钥已换，但归档仍有 refresh token 和会话记录。按原站要求撤销旧会话并重新登录。核查删除账本、恢复代次、授权、在途任务和可能需要重新配置的 Vault 密钥后再放行数据访问。

## 4　启动和验收（服务器）

```bash
cd ~/osborn-pa-personal
docker compose up -d --wait app scheduler
docker compose up -d tailscale
docker compose logs --tail=60 tailscale
```

管理员私下打开日志中的登录链接授权，确认设备名为 osbornpa、证书域名完全匹配。若有同名冲突，先处理旧设备。等待 Serve 就绪。

```bash
docker compose up -d --wait --wait-timeout 180
docker compose exec tailscale tailscale serve status
docker compose ps
./smoke.sh
```

Serve 应仅显示 tailnet HTTPS → http://gateway:8080。smoke 在内网网关测试登录页、两位同权限临时管理员、目标 API、跨用户和匿名 REST 隔离，最后降权、删目标和账号。不要中断；清理报错按输出的 UUID 核查。另用获授权设备打开新站，实测登录、刷新、目标及图片，再用未授权设备验证无法访问。检查浏览器没有向旧站发业务请求，构建刻意不带 NEXT_PUBLIC_INBOX_TOKEN，依赖它的旧早报卡片不会显示。

### 文件恢复

pg_dump 只有对象元数据。先在服务器核对下面的桶清单。为空可跳过；有数据时须另恢复文件。以下针对源码使用的公开桶，把备份内容原样放在服务器私有目录 ~/article-images 下。只在刚恢复的副本运行，按原路径覆盖并下载比对。其他桶也必须逐一核查，勿直接复制到 Storage 的内部卷目录。

```bash
docker compose exec -T db psql -U supabase_admin -d personal -c \
 'select bucket_id,count(*) from storage.objects group by bucket_id'
docker compose run --rm -T --no-deps -u "$(id -u):$(id -g)" -v "$HOME/article-images:/images:ro" app node --input-type=module <<'JS'
import { createClient } from '@supabase/supabase-js'
import { readdirSync, readFileSync } from 'node:fs'
const e = process.env
const bucket = createClient(e.SUPABASE_URL, e.SUPABASE_SERVICE_ROLE_KEY).storage.from('article-images')
let count = 0
for (const f of readdirSync('/images', {recursive:true,withFileTypes:true})) {
  if (!f.isFile()) continue
  const path = f.parentPath + '/' + f.name
  const key = path.slice('/images/'.length), bytes = readFileSync(path)
  const type = {jpg:'jpeg', jpeg:'jpeg', png:'png', gif:'gif', webp:'webp'}[key.split('.').pop().toLowerCase()]
  if (!type || (await bucket.upload(key, bytes, {upsert:true,contentType:'image/'+type})).error) throw Error('upload failed')
  const { data, error } = await bucket.download(key)
  if (error || !bytes.equals(Buffer.from(await data.arrayBuffer()))) throw Error('verify failed')
  count++
}
console.log('verified', count)
JS
```

将 verified 与导出时对象总数和路径清单核对。旧站 Markdown 在别的客户端仍可能含旧绝对地址，需要分别处理。

## 5　正式切换

1. 演练通过后冻结旧站写入，停 Vercel Cron、所有 webhook、Mac、Brain 和其他 worker，清空或核对待发队列。记录停写时刻。重新导出数据库及对象，按第 6 步切到未使用的 live 卷组，重复第 3、4 步。只保留一个可写入口。
2. 依 [env.example](env.example) 逐项运行 `./set-secret.sh OPENAI_API_KEY` 等命令，输入原值，不加引号。输入空行可清除普通配置。按原站恢复预算、模型、APP_STATE 和 Brain 开关。密码登录无需 SMTP，邀请、重置、改邮箱须配置 SMTP。OAuth 同时配置 GoTrue、前后端提供商和新站 /auth/v1/callback，手动绑定须显式开启。改 NEXT_PUBLIC_* 后先 `docker compose build app`，再 `docker compose up -d --wait`。复测登录和隔离。
3. 按清单重指客户端并逐个恢复消费者。公网 webhook 无法直接访问；长轮询等替代适配器未包含。保持 PA_MCP_POOL_URL 为空。确认没有旧 cron 在跑，消息和付费授权无误后才启用下列开关。grain 默认会尝试付费调用，若不用先设 KNOWLEDGE_GRAIN_JOBS=off。auto-shift 改用其唯一支持的 POST，会写 Notion；auto-gantt 保持原 GET 预览。

```bash
./set-secret.sh JOBS_ENABLED    # 输入 on
docker compose up -d --wait scheduler
docker compose logs --tail=30 scheduler
```

只运行一个 scheduler。按 UTC 读原 vercel.json，发起前记下分钟，停机不补跑，失败不自动重试。按日志核对 HTTP 状态和业务结果。切换后定期独立加密备份 personal 库、对象、配置和卷，验证可恢复后才退役旧服务。

## 6　重试与回退

- 换空卷时先确认任务关闭、数据已备份，在服务器执行下列命令。DATA_SET 同时选择数据库、数据库配置和对象卷，保留原卷、Tailscale 身份和调度去重记录。默认 trial，重试可用 trial2，正式切换可用 live。切回已有卷前同样先停写、备份并 down，选回原后缀，然后直接按第 4 步启动，不再运行恢复脚本。

```bash
cd ~/osborn-pa-personal
docker compose down             # 不加 -v
./set-secret.sh DATA_SET        # 输入未用过的后缀
docker compose config --quiet
grep '^DATA_SET=' .env
docker compose up -d --wait db
```

- 回退先输入 `./set-secret.sh JOBS_ENABLED` 的值 off，停止 scheduler、全部外部写入和消费者，再 `docker compose stop`。未在新站写入时可重指原客户端和回调，恢复旧站，再单独恢复旧任务。已有写入时先加密保存新库、对象和账本，核对增量、删除及已发消息，完成对账再切，禁止双写或盲目覆盖。镜像降级不会撤销数据库迁移。

## 验证范围

在 Mac 副本上完成 Node 22 离线依赖安装、Next.js 生产构建、内存请求与模拟恢复、UTC 调度检查，另用独立 Compose CLI 离线解析配置。未构建 Linux 镜像、启动容器、连接服务器、恢复真实归档或实测 RLS、Storage、Tailscale 与外部集成。第 3、4 步是切换前的实际验收。
