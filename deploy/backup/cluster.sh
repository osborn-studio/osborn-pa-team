# Disposable PostgreSQL 17 instance for the drill and the offline test.
# The caller creates a private empty directory and installs an EXIT trap.
start_cluster() {
  local dir=$1
  export PGHOST="$dir" PGPORT=55432 PGUSER=ospa PGDATABASE=ospa
  # Darwin sockaddr_un.sun_path has 104 bytes, including the terminating NUL.
  local socket="$dir/.s.PGSQL.$PGPORT"
  (( $(printf %s "$socket" | wc -c) < 104 )) || die "Unix socket path too long: $socket"
  "$PG_BIN/initdb" -D "$dir" -U ospa --no-sync --auth-local=trust --auth-host=reject >/dev/null
  cat >> "$dir/postgresql.conf" <<'CONF'
listen_addresses = ''
unix_socket_directories = '.'
unix_socket_permissions = 0700
port = 55432
CONF
  "$PG_BIN/pg_ctl" -D "$dir" -l "$dir/server.log" -w start >/dev/null || {
    cat "$dir/server.log" >&2
    die 'Could not start temporary PostgreSQL'
  }
  "$PG_BIN/psql" -Xqw -v ON_ERROR_STOP=1 -d postgres <<'SQL'
CREATE ROLE ospa_app NOLOGIN;
CREATE DATABASE ospa OWNER ospa TEMPLATE template0;
SQL
}

remove_cluster() {
  local dir=$1
  if [[ -f $dir/postmaster.pid ]]; then
    "$PG_BIN/pg_ctl" -D "$dir" -m immediate -w stop >/dev/null || return 1
  fi
  rm -rf -- "$dir"
}
