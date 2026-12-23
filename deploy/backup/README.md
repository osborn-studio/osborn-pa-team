# 在 Mac 上备份和恢复 ospa

Mac 通过 SSH 调用服务器 `~/osborn-pa` 里的 Compose 服务 `db`。备份时，`pg_dump -Fc` 的输出直接交给 `age` 加密。Mac 只保存密文和一份含表名、行数的明文清单。恢复演练会在外接盘上临时写入解密后的数据库，请使用加密的 APFS 卷并预留一个完整数据库的空间。

## 首次配置

在操作员的 Mac 上安装 Homebrew 的 `age` 和 `postgresql@17`。脚本使用 `/opt/homebrew/opt/postgresql@17/bin`，无需启动 Homebrew 数据库服务。从仓库根目录进入 Bash，执行以下命令一次。

```bash
/bin/bash
cd deploy/backup
umask 077
cfg="$HOME/.config/ospa-backup"
mkdir -p "$cfg"
chmod 700 "$cfg"
age-keygen -o "$cfg/identity.txt"
age-keygen -y -o "$cfg/recipients.txt" "$cfg/identity.txt"
cp -n config.example "$cfg/config"
chmod 600 "$cfg/"{identity.txt,recipients.txt,config}
```

将 **`identity.txt` 私钥的第二份副本** 存入异地保管的加密离线介质或可独立访问的密码管理器，验证副本能解密。不要和备份盘放在一起，也不要提交到仓库或上传到服务器。若丢失全部匹配的私钥，公钥文件 `recipients.txt` 无法解密，已有备份中的数据将无法找回。换钥时保留旧私钥，直到对应备份全部过期。

编辑 `~/.config/ospa-backup/config`。三个脚本都按 Bash 代码读取它，只使用可信文件。可用环境变量 `OSPA_BACKUP_CONFIG` 指定其他配置的绝对路径。

| 变量 | 应填内容 |
| --- | --- |
| `HOST` | SSH 别名或 `用户@主机`，远程用户须能执行 Docker Compose |
| `DEST` | 已挂载卷下的专用目录，如 `/Volumes/AIMATE_WORK/ospa-backups`。请用较短的真实路径，避免符号链接和超过 macOS 的 Unix 套接字路径长度限制 |
| `RECIPIENTS` | 上面生成的公钥文件的绝对路径 |
| `IDENTITY` | 对应的私钥文件的绝对路径，备份校验和恢复均需要 |

预先核对服务器主机指纹，配好 SSH 密钥和 `known_hosts`。确保登录用户能在无交互环境访问外接盘、使用 SSH 和读取 age 私钥。另行加密保存服务器的 `app.env`、`db.env`、`compose.env` 和部署版本。数据库备份不包含这些配置，丢失原 `TOKEN_KEY` 会导致应用无法解密已存的飞书令牌。

## 手动备份和监控

以下命令均在 Mac 的 `deploy/backup` 目录执行。

```bash
source "${OSPA_BACKUP_CONFIG:-$HOME/.config/ospa-backup/config}"
ssh -o BatchMode=yes "$HOST" 'cd ~/osborn-pa && docker compose --env-file ./compose.env ps db'
./backup.sh
./status.sh
./status.sh 12
```

备份使用 UTC 文件名 `ospa-YYYYMMDDTHHMMSSZ.dump.age`。脚本先写 `.partial`，再解密流并用 `pg_restore` 校验，成功后才发布。旁边的 `.dump.age.manifest` 记录时间、密文字节数、SHA-256 和与导出**同一快照**的逐表行数。保留两份文件，不要单独改名。最近 14×24 小时的备份全部保留，当前及之前 7 个 ISO 周各保留最新一份，始终保留最新成功备份。卷未挂载或已有备份运行时脚本拒绝启动。异常断电后如残留 `.backup.lock`，先确认没有进程仍在备份，再检查并清理残留锁。

`status.sh` 从新到旧校验清单和密文摘要，遇到损坏或不完整的备份会在标准错误中提示并跳过。它打印最近一份校验通过的备份距今多久。超过默认 8 小时返回 1，传入 `12` 则放宽至 12 小时。监控应对所有非零退出码告警，包括磁盘离线或没有可用备份。

## 用 launchd 每 6 小时备份

将下面内容保存为 `~/Library/LaunchAgents/com.osborn.ospa-backup.plist`。替换脚本和日志的绝对路径，确保目录已存在。launchd 不展开 `~` 或 `$HOME`。

```xml
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>com.osborn.ospa-backup</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/operator/osborn-pa-team/deploy/backup/backup.sh</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StartInterval</key><integer>21600</integer>
  <key>StandardOutPath</key><string>/Users/operator/Library/Logs/ospa-backup.log</string>
  <key>StandardErrorPath</key><string>/Users/operator/Library/Logs/ospa-backup.err</string>
</dict>
</plist>
```

```bash
plist="$HOME/Library/LaunchAgents/com.osborn.ospa-backup.plist"
plutil -lint "$plist"
launchctl bootstrap "gui/$(id -u)" "$plist"
launchctl kickstart "gui/$(id -u)/com.osborn.ospa-backup"
launchctl print "gui/$(id -u)/com.osborn.ospa-backup"
```

首次触发后检查日志、退出码和 `./status.sh`。LaunchAgent 依赖用户登录，睡眠期间可能错过执行。修改配置或暂停定时任务时，等当前备份结束后执行 `launchctl bootout "gui/$(id -u)" "$plist"`，恢复时再次执行 `bootstrap`。

## 恢复演练

```bash
./restore-drill.sh
./restore-drill.sh "$DEST/ospa-20261223T060000Z.dump.age"
```

第一条选最新的有效备份，第二条演练指定文件，需换成实际文件名。默认使用配置中的 `IDENTITY`，也可以在备份文件名后追加旧私钥文件路径。只恢复可信来源的备份。

脚本在外接盘上初始化仅监听私有 Unix 套接字的 PostgreSQL 17 临时集群，先创建 `ospa_app NOLOGIN`，再恢复权限和行级安全策略。超级用户 `ospa` 对照清单核对每张实体表的行数，分区表按叶子分区计数。检查输出中的文件名、逐表预期与实际行数及最终 PASS 或 FAIL。正常结束或报错时脚本都会停止并清理临时集群。建议首次备份后、换钥后和定期执行。

运行 `./test.sh` 可用临时密钥、本地临时数据库和模拟 SSH 测试整套流程，不访问生产服务器。测试目录由 `OSSTACK_SCRATCH_ROOT` 指定，默认在 `/Volumes/AIMATE_WORK/99_SANDBOX/osstack`。使用其他外接卷时可执行 `OSSTACK_SCRATCH_ROOT=/Volumes/卷名/osstack ./test.sh`。如果 `initdb` 报 `shmget ... Operation not permitted`，说明环境禁止创建共享内存，数据库相关测试还没有完成。

## 将指定备份恢复到服务器

**先确认目标主机、恢复时间点和可接受的数据损失。** 切换后，备份时间点之后的写入只在原库中。安排维护窗口，暂停定时备份和所有写入，确认服务器有空间并存两份数据库。若是全新服务器，先按[部署说明](../README.md)还原配置和匹配的应用版本，启动 `db` 并等待健康，暂不启动应用。以下步骤假设原库或新初始化的空库叫 `ospa`，`ospa_recovery` 和 `ospa_before_restore` 尚不存在。

### 1. 在 Mac 的同一个 Bash 会话里选文件并演练

进入 `deploy/backup`，替换文件名。任一步报错就停止，查明原因后再继续。下面的 `remote` 只接收文中的固定命令。

```bash
set -euo pipefail
source "${OSPA_BACKUP_CONFIG:-$HOME/.config/ospa-backup/config}"
file="$DEST/ospa-20261223T060000Z.dump.age"
./restore-drill.sh "$file"
remote() {
  ssh -o BatchMode=yes "$HOST" "cd ~/osborn-pa && docker compose --env-file ./compose.env $1"
}
admin() {
  remote 'exec -T db psql -X -v ON_ERROR_STOP=1 -U ospa -d postgres'
}
remote 'ps'
admin <<'SQL'
SELECT datname FROM pg_database ORDER BY datname;
SQL
```

### 2. 停止应用并准备空库

```bash
remote 'stop app'
```

若原库可用，此时执行一次 `./backup.sh` 留下停写时的副本。该操作会触发保留策略，先将选定的旧备份和清单另存到保留目录之外，并将 `file` 指向该副本。然后创建恢复库。

```bash
admin <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ospa_app') THEN
    CREATE ROLE ospa_app NOLOGIN;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname = 'ospa_app'
                AND (rolcanlogin OR rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Check privileges of ospa_app';
  END IF;
END;
$$;
CREATE DATABASE ospa_recovery OWNER ospa TEMPLATE template0;
SQL
```

### 3. 流式恢复并核对每张表

Mac 解密后通过 SSH 送入新库。保留所有者、授权和 RLS 策略。只有恢复成功且两边行数完全一致才继续。

```bash
age -d -i "$IDENTITY" "$file" |
  remote 'exec -T db pg_restore -U ospa -d ospa_recovery --exit-on-error --single-transaction'
expected=$(awk -F '\t' '$1 == "rows"' "$file.manifest" | LC_ALL=C sort)
actual=$(remote 'exec -T db psql -XqAt -v ON_ERROR_STOP=1 -U ospa -d ospa_recovery' \
  < counts.sql | LC_ALL=C sort)
diff -u <(printf '%s\n' "$expected") <(printf '%s\n' "$actual")
```

### 4. 在维护库中交换库名并验证服务

确认没有其他客户端占用原库或新库。两次改名放在一个事务中，遇到占用等错误时先排查连接并核实库名，不要删除原库。

```bash
admin <<'SQL'
BEGIN;
ALTER DATABASE ospa RENAME TO ospa_before_restore;
ALTER DATABASE ospa_recovery RENAME TO ospa;
COMMIT;
SQL
remote 'up -d app'
remote 'ps'
remote 'logs --tail=100 app'
```

核对服务健康、登录、公司间数据隔离、日历和推送。通过后恢复写入和定时备份，重新备份并演练。保留 `ospa_before_restore` 至确认无需回滚。

### 5. 仅在切换后验证失败时回滚

保持停写，确认 `ospa_before_restore` 存在且 `ospa_failed` 不存在。若应用已写入新数据，切换前决定如何保留和核对这些变更。若 Bash 已退出，先重新加载步骤 1 中的配置及两个函数并打开 `set -euo pipefail`。

```bash
remote 'stop app'
admin <<'SQL'
BEGIN;
ALTER DATABASE ospa RENAME TO ospa_failed;
ALTER DATABASE ospa_before_restore RENAME TO ospa;
COMMIT;
SQL
remote 'up -d app'
remote 'ps'
```
