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
set -a
source "$root/data/app.env"
set +a
export NODE_ENV=production HOST=127.0.0.1 PORT=18081 MEROWL_ORIGIN=http://127.0.0.1:18080 MEROWL_LOCAL_HTTP=1
export MEROWL_AI_KEY_FILE="$root/data/ai-key" MEROWL_SETUP_FILE="$root/data/setup-token"
export MEROWL_GITHUB_ALLOW_ISSUE_WRITES=0 MEROWL_GITHUB_AUTO_ANALYZE=0 MEROWL_AI_ALLOW_REMOTE=0
export PGHOST=127.0.0.1 PGPORT=15488 PGUSER=merowl_app PGDATABASE=merowl REDIS_HOST=127.0.0.1 REDIS_PORT=16388
unset DATABASE_URL MEROWL_GITHUB_PRIVATE_KEY_FILE MEROWL_GITHUB_CLIENT_SECRET_FILE MEROWL_GITHUB_WEBHOOK_SECRET_FILE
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
