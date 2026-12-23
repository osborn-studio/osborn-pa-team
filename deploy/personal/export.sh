#!/bin/bash
set +x
umask 077
if [ "$#" -ne 0 ]; then echo '请勿传参，请在提示后粘贴连接串。' >&2; exit 1; fi
# Keep the terminal on fd 3. Only this fixed program goes through the here-document.
exec /usr/bin/python3 -IB - "$0" 3<&0 <<'PY'
import datetime, getpass, hashlib, json, os, re, signal, sys, tempfile, time, warnings
from collections import deque
from contextlib import contextmanager, ExitStack, suppress
from pathlib import Path
from subprocess import Popen, PIPE, DEVNULL, check_output
from threading import Thread
from urllib.parse import urlsplit, unquote

sys.stdin = os.fdopen(3)
warnings.simplefilter('error', getpass.GetPassWarning)
bin_dir = Path(os.getenv('PG_BIN', '/opt/homebrew/opt/postgresql@17/bin'))
sql = Path(sys.argv[1]).with_name('export-counts.sql').resolve()
keys = Path(os.getenv('RECIPIENTS', '~/.config/ospa-backup/recipients.txt')).expanduser().absolute()
dest = Path(os.getenv('DEST', '/Volumes/AIMATE_WORK/Backups/osborn-pa-personal'))
os.environ['PATH'] += ':/opt/homebrew/bin'
for key in list(os.environ):
    if key.startswith('PG'):
        del os.environ[key]

def fail(message):
    sys.exit('导出失败：' + message)

def status(message):
    print(message, file=sys.stderr, flush=True)

def ensure_keys():
    if keys.is_file():
        return
    if not sys.stdin.isatty() or os.path.lexists(keys):
        fail('请检查 age 公钥文件。首次生成密钥请在终端中运行。')
    keys.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if keys.parent == Path.home()/'.config/ospa-backup':
        keys.parent.chmod(0o700)
    elif keys.parent.stat().st_mode & 0o077:
        fail('请将自定义密钥目录的权限设为 700。')
    identity = keys.with_name('identity.txt')
    if not os.path.lexists(identity):
        check_output(['age-keygen', '-o', identity], stderr=DEVNULL)
    public = check_output(['age-keygen', '-y', identity], stderr=DEVNULL)
    with keys.open('xb') as out:
        out.write(public)
    status(f'请务必将 {identity} 另存一份到其他安全地点。没有这把私钥，任何备份都无法打开。')

def hidden(prompt):
    if sys.stdin.isatty():
        return getpass.getpass(prompt)
    return sys.stdin.readline().rstrip('\r\n')

def connection():
    uri = hidden('粘贴 Session pooler 连接串（不回显）：').strip()
    u = urlsplit(uri.replace(':[YOUR-PASSWORD]@', ':@'))
    if u.port == 6543:
        fail('6543 是事务池端口，请改用 Session pooler（5432）。')
    if u.scheme not in ('postgresql', 'postgres') or not u.hostname or not u.username or u.fragment:
        fail('请使用 Connect → Session pooler 的 PostgreSQL 连接串。')
    password = unquote(u.password) if u.password else hidden('数据库密码（不回显）：')
    if not password or re.search(r'[\0\r\n]', password):
        fail('数据库密码为空或格式不支持。')
    host = u.netloc.rsplit('@', 1)[-1]
    host = host.split(':')[0] if host.lower().startswith('%2f') else u.hostname
    return dict(PGHOST=unquote(host), PGPORT=str(u.port or 5432), PGUSER=unquote(u.username),
                PGDATABASE=unquote(u.path[1:]) or 'postgres', PGSSLMODE='require',
                PGGSSENCMODE='disable', PGCONNECT_TIMEOUT='15', PGCLIENTENCODING='UTF8',
                PGOPTIONS='-c statement_timeout=0 -c lock_timeout=0 -c idle_in_transaction_session_timeout=0'), password

@contextmanager
def pg(tool, *args):
    # PG* carries the address. With no controlling tty, -W reads one literal
    # password from a private pipe (service files trim trailing spaces).
    connect = ['-W', '-d', 'keepalives=1 keepalives_idle=30 keepalives_interval=10 keepalives_count=5']
    if args == ('--version',):
        connect = []
    with Popen([bin_dir/tool, *connect, *args], env=dict(os.environ, **params),
               start_new_session=True, stdin=PIPE, stdout=PIPE, stderr=PIPE) as p:
        # Drain concurrently even while the snapshot session is idle. Never spool stderr to disk.
        tail = deque(maxlen=10)
        def drain():
            # Consume the whole password even if an echoed URI contains unescaped spaces.
            secret = re.escape(password)
            mask = re.compile(r'(?i:postgres(?:ql)?://)(?:' + secret + r'|\S)*|' + secret)
            for raw in p.stderr:
                msg = raw.decode(errors='replace').rstrip('\r\n')
                if not re.search(r'(?:^|:)\s*(?:DETAIL|CONTEXT|LINE)\b', msg, re.I):
                    tail.append(mask.sub('***', msg))
        reader = Thread(target=drain, daemon=True)
        reader.start()
        try:
            if connect:
                p.stdin.write(password.encode() + b'\n')
                p.stdin.flush()
            if tool != 'psql':
                p.stdin.close()
            yield p
        except KeyboardInterrupt:
            p.terminate()
            raise
        finally:
            p.stdout.close()
            with suppress(BrokenPipeError):
                p.stdin.close()
            p.wait()
            reader.join()
            if p.returncode and tail:
                status('\n'.join(tail))

def encrypt(path, tool, *args):
    verify = tool == 'pg_dump'
    with ExitStack() as stack:
        enter = stack.enter_context
        source = enter(pg(tool, *args))
        out = enter(path.open('xb'))
        age = enter(Popen(['age', '-R', keys], stdin=PIPE, stdout=out, stderr=DEVNULL))
        if verify:
            check = enter(Popen([bin_dir/'pg_restore', '-Fc', '--list'], stdin=PIPE,
                                stdout=DEVNULL, stderr=DEVNULL))
            status('正在导出：0 MB')
            update = time.monotonic() + 5
        for block in iter(lambda: source.stdout.read(131072), b''):
            age.stdin.write(block)
            if verify and time.monotonic() >= update:
                status(f'正在导出：{out.tell() / 1048576:.1f} MB')
                update = time.monotonic() + 5
            # --list can close its end as soon as it has read the archive directory.
            if verify and not check.stdin.closed:
                try:
                    check.stdin.write(block)
                except BrokenPipeError:
                    with suppress(BrokenPipeError):
                        check.stdin.close()
        age.stdin.close()
        if age.wait() or not out.tell():
            fail('age 加密失败，请检查公钥和磁盘。')
        if verify:
            status(f'已导出 {out.tell() / 1048576:.1f} MB，正在检查归档…')
            with suppress(BrokenPipeError):
                check.stdin.close()
            if source.wait() or check.wait():
                fail('pg_dump 或 pg_restore --list 失败，请检查权限和磁盘。')
        elif source.wait():
            path.unlink()
            status('警告：托管数据库可能限制角色导出，本次未保存角色。')

def exclusions(denied):
    blocked, excluded, flags = [], [], []
    for schema, table, optional in denied:
        parts = [schema] if table is None else [schema, table]
        name = '.'.join(parts)
        if not optional:
            blocked.append(name)
            continue
        excluded.append(name)
        # pg_dump interprets even a single -T/-N argument as a pattern.
        pattern = '.'.join('"' + part.replace('"', '""') + '"' for part in parts)
        flags.append(('--exclude-schema=' if table is None else '--exclude-table=') + pattern)
    if blocked:
        fail('无权读取以下必需的架构、表或序列：' + '、'.join(blocked))
    if excluded:
        status('已排除无权读取的对象：' + '、'.join(excluded).replace('\n', r'\n').replace('\r', r'\r'))
    return excluded, flags

def dump(folder):
    with pg('pg_dump', '--version') as v:
        version_text = v.stdout.read()
        if v.wait():
            fail('无法检查 pg_dump 版本。')
        client = int(re.search(rb'PostgreSQL\) (\d+)', version_text)[1])
    with pg('psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-c',
            "SELECT current_setting('server_version_num'), current_setting('server_version')", '-f', '-') as p:
        def line():
            data = p.stdout.readline()
            if not data:
                fail('连接或计数失败，请检查密码、读权限和绕过行级安全策略（RLS）的权限。')
            return data.decode().rstrip('\n')
        number, version = line().split('|', 1)
        major = int(number) // 10000
        if major > client:
            fail(f'服务端 PostgreSQL {major} 高于客户端 {client}，请升级客户端。')
        status(f'已连接 PostgreSQL {major}，正在检查读取权限…')
        p.stdin.write(sql.read_bytes() + b'\n')
        p.stdin.flush()
        excluded, flags = exclusions(json.loads(line()))
        status('正在统计行数…')
        snapshot, extensions = line(), json.loads(line())
        counts, total = {}, 0
        for record in iter(line, 'BUCKETS'):
            table, kind, count = json.loads(record)
            counts[table] = count
            if kind == 'r':
                total += count
        buckets = [json.loads(record) for record in iter(line, 'DONE')]
        status('Storage 对象行数：' + ('，'.join(f"{b['bucket_id']}={b['rows']}" for b in buckets) or '0')
               + '。文件内容需另行下载。')
        if not total:
            fail('所有表的总行数为 0，拒绝保存空备份。')
        names = ['public.goals', 'public.calendar_events', 'public.saved_urls', 'public.content_item']
        if not any(counts.get(t) for t in names[:2]):
            fail('public.goals 和 public.calendar_events 均为空或不存在。')
        archive = folder/'personal.dump.age'
        encrypt(archive, 'pg_dump', '-Fc', '--snapshot='+snapshot, *flags)
        p.stdin.write(b'COMMIT;\n')
        p.stdin.close()
        if p.wait():
            fail('快照事务异常结束。')
    roles = folder/'roles.sql.age'
    encrypt(roles, 'pg_dumpall', '--roles-only', '--no-role-passwords', '-l', 'postgres')
    digest = hashlib.sha256()
    with archive.open('rb') as f:
        for block in iter(lambda: f.read(1048576), b''):
            digest.update(block)
    manifest = dict(time=stamp, size=archive.stat().st_size, sha256=digest.hexdigest(),
                    server_version=version, extensions=extensions, rows=counts, total_rows=total,
                    excluded=excluded, storage=dict(objects_by_bucket=buckets, files_included=False),
                    roles=roles.exists())
    (folder/'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n')
    return f'共 {len(counts)} 张表，{total} 行。' + ' '.join(
        f'{t[7:]}={counts[t]}' for t in names if t in counts)

def interrupt(*_):
    raise KeyboardInterrupt

try:
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        signal.signal(sig, interrupt)
    volume = Path(*dest.parts[:3])
    if len(dest.parts) < 4 or dest.parts[:2] != ('/', 'Volumes') or not volume.is_mount():
        fail('目标卷未挂载，请先连接备份盘。')
    if dest.resolve() != dest:
        fail('请检查目标路径。')
    ensure_keys()
    os.chdir(volume)
    params, password = connection()
    target = dest.relative_to(volume)
    target.mkdir(parents=True, exist_ok=True)
    target.chmod(0o700)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    with tempfile.TemporaryDirectory(dir=target, prefix=stamp+'-', suffix='.partial') as tmp:
        summary = dump(Path(tmp))
        final = Path(tmp).with_suffix('')
        os.rename(tmp, final)
    print(summary, volume/final/'personal.dump.age', sep='\n')
except KeyboardInterrupt:
    fail('操作已中断。')
except BrokenPipeError:
    fail('数据管道中断，请检查数据库连接和 age 公钥。')
except Exception:
    # Exception arguments can include the original URI.
    fail('请检查连接串、客户端、公钥和磁盘。')
PY
