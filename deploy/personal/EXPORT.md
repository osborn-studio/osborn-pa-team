# 手动导出个人版数据库

在 Mac 上挂载 AIMATE_WORK，确认已安装 Homebrew 的 `age`、`postgresql@17` 和系统命令行工具（`/usr/bin/python3`）。

1. 打开 Supabase 个人版项目，点顶部 **Connect**，在 **Connection string** 里选 **URI → Session pooler**。复制端口为 **5432** 的连接串，保留用户名 `postgres.<项目标识>` 和 `[YOUR-PASSWORD]`。不要选 **Transaction pooler**（6543）。
2. 在终端的任意目录运行这一条命令。

```sh
/Volumes/AIMATE_WORK/Developer/CodeX/osborn-pa-team/deploy/personal/export.sh
```

3. 按提示粘贴连接串，再输入原始数据库密码。两次输入都不回显，特殊字符无需转义。**重置密码可能中断共用该密码的应用和定时任务。**

首次在终端运行时，如果缺少公钥，脚本会在 `~/.config/ospa-backup/` 生成 `identity.txt`（私钥）和 `recipients.txt`（公钥）。已有私钥会复用，已有公钥可直接用于导出，也可用 `RECIPIENTS` 指定公钥文件。**请把 identity.txt 另存一份到其他安全地点。丢失私钥就无法打开备份。**

## 如何看结果

- 终端依次显示连接、权限检查、行数统计、已导出的 MB 数和归档检查。托管的 `postgres` 需能绕过 RLS。若列出无权读取的必需对象，本次导出会停止。请检查架构的 USAGE 和表、序列的 SELECT 权限。
- “已排除”列出无权读取的平台对象或迁移记录表（`auth.schema_migrations`、`storage.migrations`）。这些对象不会进入归档和行数统计。
- Storage 按桶显示 `storage.objects` 的行数。**文件内容需另行下载**，数据库备份只保存对象记录。

成功后终端打印总行数、关键表行数和文件路径。打开 `/Volumes/AIMATE_WORK/Backups/osborn-pa-personal/` 下对应的时间戳目录。

| 文件 | 内容 |
| --- | --- |
| `personal.dump.age` | 加密数据库归档，已用 `pg_restore --list` 检查目录。完整恢复演练仍需私钥。 |
| `roles.sql.age` | 加密角色脚本，不含角色密码。平台禁止导出角色时会警告并省略此文件。 |
| `manifest.json` | 明文清单，含版本、扩展、表名和行数、密文大小及 SHA-256。`excluded` 列出排除项，`storage` 记录各桶行数和 `files_included: false`。 |
