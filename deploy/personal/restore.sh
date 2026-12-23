#!/bin/bash
# Mac only. The age identity comes from fd 3. No SSH command inherits this fd.
set +x
set -eu
if [[ $# != 2 || -t 0 ]]; then
    echo '用法  ./restore.sh SSH_HOST EXPORT_DIR < age-identity.txt' >&2
    exit 2
fi
exec /usr/bin/python3 -IB - "$0" "$@" 3<&0 <<'PY'
import hashlib, json, os, re, sys
from pathlib import Path
from subprocess import check_output, Popen, run, PIPE, DEVNULL

_, script, host, directory = sys.argv
folder = Path(directory).resolve()
archive = folder/'personal.dump.age'
os.environ['PATH'] += ':/opt/homebrew/bin'
ssh = ['ssh', '-T', '-o', 'BatchMode=yes', '--', host]
compose = 'cd ~/osborn-pa-personal && docker compose '
db = 'exec -T db '
age = ['age', '--decrypt', '-i', '-']

def require(ok, message):
    if not ok:
        sys.exit('FAIL — ' + message)

def remote(command, data=b''):
    return check_output([*ssh, compose + command], input=data, stderr=DEVNULL).decode().strip()

def sql(text, database='personal'):
    return remote(db + 'psql -XqAtw -v ON_ERROR_STOP=1 -U supabase_admin -d ' + database,
                  text.encode())

stage = '读取清单和核验密文'
try:
    meta = json.loads((folder/'manifest.json').read_text())
    counts = Path(script).with_name('export-counts.sql').read_text()
    excluded = set(meta.get('excluded', []))
    require({'auth.schema_migrations','storage.migrations'} <= meta['rows'].keys(),
            '缺少 Auth 或 Storage 迁移记录，须取得完整导出，不能猜测版本')
    if excluded:
        print('注意，清单排除的对象不会恢复：', ', '.join(sorted(excluded)))
    require(meta['server_version'].startswith('17.') and {'vector','pgcrypto'} <= meta['extensions'].keys()
            and {'auth.users','storage.buckets','storage.objects','public.goals',
                 'account_erase_private.wrapped'} <= meta['rows'].keys(), '需要完整的个人版 PG17 导出')
    digest = hashlib.sha256()
    with archive.open('rb') as f:
        for block in iter(lambda: f.read(1048576), b''):
            digest.update(block)
    require(meta['size'] == archive.stat().st_size and meta['sha256'] == digest.hexdigest(),
            '密文大小或 SHA256 不符')

    stage = '本地读取 age 身份和角色名'
    with os.fdopen(3, 'rb') as key:
        identity = key.read()
    require(identity, '缺少 age 身份')
    # Never replay pg_dumpall role attributes, memberships or credential changes.
    roles = {'powersync_role', 'pa_mcp', 'pa_revocation_reader_owner', 'supabase_functions_admin'}
    if meta['roles']:
        raw = check_output([*age, folder/'roles.sql.age'], input=identity, stderr=DEVNULL)
        roles.update(re.findall(r'^CREATE ROLE "?([a-zA-Z_][a-zA-Z_0-9]{0,62})"?;', raw.decode(), re.M))
    names = ','.join("'" + r + "'" for r in sorted(roles) if not r.startswith('pg_'))

    stage = 'SSH、数据库和扩展预检'
    require(remote('ps --status running --services') == 'db', '请仅启动 db')
    check, available = sql("""
      SELECT current_setting('server_version_num')::int / 10000 = 17
        AND NOT EXISTS (SELECT FROM pg_database WHERE datname = 'personal');
      SELECT json_agg(name) FROM pg_available_extensions;
    """, 'postgres').splitlines()
    require(check == 't', '要求 PG17 且 personal 数据库尚未创建')
    missing = meta['extensions'].keys() - set(json.loads(available))
    require(not missing, '镜像缺少扩展 ' + ', '.join(sorted(missing)))

    # A new template0 DB retains cluster roles but avoids seeded auth/storage
    # tables and broader default grants. PG17 handles the built-in public schema.
    stage = '新建 personal 数据库和缺失角色'
    sql(rf"""
      CREATE DATABASE personal WITH OWNER postgres TEMPLATE template0;
      REVOKE CONNECT ON DATABASE personal FROM PUBLIC;
      SELECT format('CREATE ROLE %I NOLOGIN NOINHERIT NOBYPASSRLS', r)
      FROM unnest(ARRAY[{names}]) AS roles(r)
      WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname=r)
      \gexec
    """, 'postgres')

    # Only redirect pg_cron after the image has finished seeding postgres.
    if 'pg_cron' in meta['extensions']:
        stage = '配置 pg_cron（禁止执行任务）'
        sql("ALTER SYSTEM SET cron.database_name = 'personal';", 'postgres')
        remote('restart db')
        remote('up -d --wait --wait-timeout 180 db')
        require(sql("SELECT current_setting('cron.launch_active_jobs') = 'off' AND "
                    "current_setting('cron.database_name') = 'personal';", 'postgres') == 't', stage)

    # Restore the complete archive as superuser, including extension placement,
    # owners, ACLs, policies, private schemas and auth migrations. No live links.
    stage = 'age 解密和 pg_restore（请核对密钥、角色及扩展兼容性）'
    restore = db + ('pg_restore -Fc -w -U supabase_admin -d personal --single-transaction '
                    '--exit-on-error --no-tablespaces --no-subscriptions')
    with Popen([*age, archive], stdin=PIPE, stdout=PIPE, stderr=DEVNULL) as source:
        source.stdin.write(identity)
        source.stdin.close()
        del identity
        result = run([*ssh, compose + restore], stdin=source.stdout, stdout=DEVNULL, stderr=DEVNULL)
        source.stdout.close()
        require(not source.wait() and not result.returncode, stage)

    stage = '核对所有表、分区和扩展'
    denied, _, ext, *records, done = sql(counts + '\nCOMMIT;\n').splitlines()
    require(done == 'DONE' and not json.loads(denied), '目标库计数权限不完整')
    split = records.index('BUCKETS')
    def buckets(items):
        return {item['bucket_id']: item['rows'] for item in items}
    if 'storage' in meta:
        require(buckets(map(json.loads, records[split+1:])) == buckets(meta['storage']['objects_by_bucket']),
                'Storage 对象数与清单不符')
    # An extension may recreate an empty platform table omitted by the exporter.
    tables = [(name,kind,n) for name,kind,n in map(json.loads, records[:split])
              if name not in excluded and name.split('.')[0] not in excluded]
    actual = {name: n for name, kind, n in tables}
    total = sum(n for name, kind, n in tables if kind == 'r')
    different = sorted(k for k in actual.keys() | meta['rows'].keys() if actual.get(k) != meta['rows'].get(k))
    require(not different and total == meta['total_rows'], '表名或行数不符 ' + ', '.join(different[:10]))
    installed = json.loads(ext)
    require(installed.keys() == meta['extensions'].keys(), '扩展集合不符')
    for name, version in installed.items():
        if version != meta['extensions'][name]:
            print('注意，扩展版本变化', name, meta['extensions'][name], '→', version)
    print('PASS — 全部', len(actual), '张表的行数一致')

    stage = '检查 RLS、授权、向量类型和删除保护'
    require(sql("""
      SELECT to_regtype('public.vector') IS NOT NULL
        AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.goals'::regclass)
        AND has_table_privilege('service_role','public.goals','SELECT')
        AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('anon','authenticated')
                        AND (rolsuper OR rolbypassrls))
        AND NOT has_function_privilege('anon','account_erase_private.permits(uuid)','EXECUTE')
        AND (SELECT bool_and(account_erase_private.wrapped_pair_ok(public_fn))
             FROM account_erase_private.wrapped);
    """) == 't', stage)

    # psql encrypts each password in the container before sending ALTER ROLE.
    stage = '配置本地登录和 PostgREST'
    remote(db + 'sh -eu', br"""
        set_password() {
            test -n "$2"
            printf '%s\n%s\n' "$2" "$2" |
              psql -Xqw -U supabase_admin -d postgres -c "\\password $1"
        }
        set_password postgres "$POSTGRES_PASSWORD"
        set_password authenticator "$REST_PASSWORD"
        set_password supabase_auth_admin "$AUTH_PASSWORD"
        set_password supabase_storage_admin "$STORAGE_PASSWORD"
    """)
    sql("""
      GRANT CONNECT ON DATABASE personal TO authenticator, supabase_auth_admin, supabase_storage_admin;
      GRANT CREATE ON DATABASE personal TO supabase_auth_admin, supabase_storage_admin;
      ALTER ROLE supabase_auth_admin IN DATABASE personal SET search_path = auth, extensions;
      ALTER ROLE supabase_storage_admin IN DATABASE personal SET search_path = storage, public, extensions;
      ALTER ROLE authenticator IN DATABASE personal SET pgrst.db_pre_request = 'public.account_deletion_request_guard';
      GRANT anon, authenticated, service_role TO authenticator;
    """)
    stage = 'GoTrue 启动和迁移（仅支持向前迁移）'
    remote('up -d --wait --wait-timeout 180 auth')
    print('PASS — 已恢复，Auth 健康检查通过')
except Exception:
    # SQL/restore diagnostics can contain user data. Report stages, never rows.
    sys.exit('FAIL — ' + stage)
PY
