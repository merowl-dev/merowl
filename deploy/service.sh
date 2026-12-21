#!/bin/bash
set -euo pipefail
umask 077
root="$HOME/merowl-prod"
cd "$root"
export PATH="$root/runtime/node/bin:$root/runtime/usr/lib/postgresql/16/bin:$root/runtime/usr/bin:/usr/bin:/bin"
export LD_LIBRARY_PATH="$root/runtime/usr/lib/x86_64-linux-gnu"
case "${1:-}" in
  postgres) exec postgres -D "$root/data/db" -h 127.0.0.1 -p 15488 -k "$root/data" ;;
  redis) exec redis-server "$root/data/redis.conf" ;;
  web) exec "$root/runtime/usr/sbin/nginx" -p "$root/data/" -c "$root/current/deploy/loopback.conf" -e stderr -g 'daemon off;' ;;
  api|worker|migrate|probe|backup) ;;
  *) exit 2 ;;
esac
# 实例级配置只从 data 目录读取，避免继承调用环境中的敏感变量。
unset DATABASE_URL MEROWL_AI_ENDPOINTS MEROWL_AI_ALLOW_REMOTE
unset MEROWL_GITHUB_APP_ID MEROWL_GITHUB_APP_SLUG MEROWL_GITHUB_CLIENT_ID MEROWL_GITHUB_REPOSITORIES
unset MEROWL_GITHUB_AUTO_ANALYZE MEROWL_GITHUB_ALLOW_ISSUE_WRITES
unset MEROWL_GITHUB_PRIVATE_KEY_FILE MEROWL_GITHUB_CLIENT_SECRET_FILE MEROWL_GITHUB_WEBHOOK_SECRET_FILE
private_file() { [[ -f "$1" && ! -L "$1" && "$(stat -c %a "$1")" == 600 ]]; }
set -a
source "$root/data/app.env"
if [[ -e "$root/data/ai.env" ]]; then
  private_file "$root/data/ai.env" || { echo 'data/ai.env 必须是 600 权限普通文件' >&2; exit 1; }
  source "$root/data/ai.env"
fi
if [[ -f "$root/data/github/app.env" ]]; then
  gh="$root/data/github"
  [[ -d "$gh" && ! -L "$gh" && "$(stat -c %a "$gh")" == 700 ]] || { echo 'data/github 必须是 700 权限目录' >&2; exit 1; }
  private_file "$gh/app.env" || { echo 'data/github/app.env 必须是 600 权限普通文件' >&2; exit 1; }
  source "$gh/app.env"
fi
set +a
export NODE_ENV=production HOST=127.0.0.1 PORT=18081 MEROWL_ORIGIN=http://127.0.0.1:18080 MEROWL_LOCAL_HTTP=1
export MEROWL_AI_KEY_FILE="$root/data/ai-key" MEROWL_SETUP_FILE="$root/data/setup-token"
export MEROWL_AI_ALLOW_REMOTE="${MEROWL_AI_ALLOW_REMOTE:-0}" MEROWL_GITHUB_AUTO_ANALYZE="${MEROWL_GITHUB_AUTO_ANALYZE:-0}"
export MEROWL_GITHUB_ALLOW_ISSUE_WRITES=0
export PGHOST=127.0.0.1 PGPORT=15488 PGUSER=merowl_app PGDATABASE=merowl REDIS_HOST=127.0.0.1 REDIS_PORT=16388
[[ "$MEROWL_AI_ALLOW_REMOTE" =~ ^[01]$ && "$MEROWL_GITHUB_AUTO_ANALYZE" =~ ^[01]$ ]] || { echo 'AI_ALLOW_REMOTE 与 GITHUB_AUTO_ANALYZE 必须为 0 或 1' >&2; exit 1; }
if [[ -f "$root/data/github/app.env" ]]; then
  [[ "$MEROWL_GITHUB_APP_ID" =~ ^[1-9][0-9]{0,15}$ && "$MEROWL_GITHUB_APP_SLUG" =~ ^[a-z0-9-]{1,80}$ && "$MEROWL_GITHUB_CLIENT_ID" =~ ^[a-zA-Z0-9_-]{5,100}$ && -n "${MEROWL_GITHUB_REPOSITORIES:-}" ]] || { echo 'data/github/app.env 配置不完整' >&2; exit 1; }
  for file in client-secret webhook-secret private-key.pem; do
    private_file "$gh/$file" && [[ -s "$gh/$file" ]] || { echo "data/github/$file 必须是非空 600 权限普通文件" >&2; exit 1; }
  done
  export MEROWL_GITHUB_CLIENT_SECRET_FILE="$gh/client-secret" MEROWL_GITHUB_WEBHOOK_SECRET_FILE="$gh/webhook-secret" MEROWL_GITHUB_PRIVATE_KEY_FILE="$gh/private-key.pem"
fi
cd "$root/current"
case "$1" in
  migrate)
    psql -X -v ON_ERROR_STOP=1 -f deploy/001-probe.sql
    exec node packages/storage/dist/migrate.js ;;
  probe)
    id=$(node apps/worker/dist/main.js --enqueue)
    [[ "$id" =~ ^[a-f0-9-]{36}$ ]]
    for i in {1..20}; do
      if [[ $(psql -XAt -c "SELECT count(*) FROM probe_receipts WHERE id='$id'") == 1 ]]; then
        echo 'queue ok'
        exit 0
      fi
      sleep 1
    done
    exit 1 ;;
  backup)
    mkdir -p "$root/backups"
    file="$root/backups/$(date -u +%Y%m%dT%H%M%SZ).dump"
    pg_dump -Fc -f "$file.partial"
    pg_restore -l "$file.partial" >/dev/null
    mv "$file.partial" "$file" ;;
  *) exec node "apps/$1/dist/main.js" ;;
esac
