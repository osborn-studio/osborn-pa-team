#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")"
# 只写本目录。已有密钥必须完整，不能在数据库已经恢复后悄悄轮换。
python3 -IB - <<'PY'
import base64, hashlib, hmac, json, os, secrets, tempfile, time
from pathlib import Path

def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode()

def token(key, role, issued):
    head = b64(b'{"alg":"HS256","typ":"JWT"}')
    data = dict(role=role, iss='supabase', iat=issued, exp=issued + 3650*86400)
    body = head + '.' + b64(json.dumps(data, separators=(',', ':')).encode())
    return body + '.' + b64(hmac.digest(key.encode(), body.encode(), hashlib.sha256))

keys = ['POSTGRES_PASSWORD','AUTH_PASSWORD','REST_PASSWORD','STORAGE_PASSWORD',
        'JWT_SECRET','CRON_SECRET']
path = Path('.env')
if not path.exists():
    data = {k: secrets.token_hex(32) for k in keys}
    issued = int(time.time())
    for role in ('anon','service_role'):
        data[role.upper() + '_KEY'] = token(data['JWT_SECRET'], role, issued)
    data['JOBS_ENABLED'] = 'off'
    with tempfile.NamedTemporaryFile(mode='w', dir='.') as f:
        f.writelines(f'{k}={v}\n' for k,v in data.items())
        f.flush()
        os.fsync(f.fileno())
        os.link(f.name, path)
else:
    data = dict(line.split('=', 1) for line in path.read_text().splitlines() if '=' in line)
    if not all(data.get(k) for k in keys + ['ANON_KEY','SERVICE_ROLE_KEY']):
        raise SystemExit('已有配置不完整，请从备份恢复')
for file in (path, Path('app.env'), Path('auth.env')):
    file.touch(exist_ok=True)
    file.chmod(0o600)
PY
