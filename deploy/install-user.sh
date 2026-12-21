#!/bin/bash
# Ubuntu 用户级独立实例。先解包工具链，应用发布目录必须为提交的完整源码。
set -euo pipefail
umask 077
root="$HOME/merowl-prod"
cd "$root"
[[ "$UID" != 0 && -d runtime && -d data && "$1" =~ ^[a-f0-9]{40}$ ]]
release="$root/releases/$1"
[[ -f "$release/deploy/service.sh" ]]
exec 9>"$root/.install.lock"
flock -n 9
export PATH="$root/runtime/node/bin:$root/runtime/tool/node_modules/.bin:$root/runtime/usr/lib/postgresql/16/bin:$root/runtime/usr/bin:/usr/bin:/bin"
export LD_LIBRARY_PATH="$root/runtime/usr/lib/x86_64-linux-gnu"
[[ "$(loginctl show-user "$USER" -p Linger --value)" == yes ]]
cd "$release"
pnpm install --frozen-lockfile --ignore-scripts --fetch-retries 2
pnpm build
node tools/check-build.mjs
"$root/runtime/usr/sbin/nginx" -p "$root/data/" -t -c "$release/deploy/loopback.conf" -e stderr
cd "$root"
if [[ ! -e data/db/PG_VERSION ]]; then
  [[ ! -e data/app.env && ! -e current ]]
  for port in 15488 16388 18080 18081; do
    [[ -z $(ss -H -lnt "sport = :$port") ]] || exit 3
  done
  initdb -D "$root/data/db" --auth-local=peer --auth-host=scram-sha-256 --no-locale -E UTF8
  mkdir data/redis
  openssl rand -hex 32 >data/ai-key
  openssl rand -hex 32 >data/setup-token
  echo "PGPASSWORD=$(openssl rand -hex 32)" >data/app.env
  echo "REDIS_PASSWORD=$(openssl rand -hex 32)" >>data/app.env
  source data/app.env
  printf 'bind 127.0.0.1\nport 16388\nprotected-mode yes\nrequirepass %s\ndir %s\nappendonly yes\nmaxmemory-policy noeviction\n' "$REDIS_PASSWORD" "$root/data/redis" >data/redis.conf
  pg_ctl -D data/db -l data/bootstrap.log -o "-h '' -k $root/data -p 15488" -w start
  trap 'pg_ctl -D data/db -m fast -w stop' EXIT
  psql -X -h "$root/data" -p 15488 -d postgres -v ON_ERROR_STOP=1 <<SQL
CREATE ROLE merowl_app LOGIN PASSWORD '$PGPASSWORD';
CREATE DATABASE merowl OWNER merowl_app;
SQL
  pg_ctl -D data/db -m fast -w stop
  trap - EXIT
  touch data/bootstrap-ok
fi
[[ -f data/bootstrap-ok && -s data/ai-key && -s data/setup-token ]]
if [[ -L current ]]; then
  bash current/deploy/service.sh backup
  systemctl --user stop merowl@web merowl@worker merowl@api
  readlink current >data/previous
fi
ln -sfn "$release" current.next
mv -Tf current.next current
mkdir -p "$HOME/.config/systemd/user"
install -m 600 current/deploy/merowl@.service "$HOME/.config/systemd/user/merowl@.service"
install -m 600 current/deploy/merowl-watch.{timer,service} "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now merowl@postgres merowl@redis
for i in {1..30};do
  if pg_isready -h 127.0.0.1 -p 15488 -d merowl -U merowl_app >/dev/null; then break; fi
  sleep 1
done
bash current/deploy/service.sh migrate
systemctl --user reset-failed merowl@web.service 2>/dev/null || true
systemctl --user enable --now merowl@api merowl@worker merowl@web
curl --retry-all-errors -fsS --retry 12 --retry-connrefused --retry-delay 2 http://127.0.0.1:18080/api/v1/setup/status
curl -fsS http://127.0.0.1:18080/ | grep -qi "<!doctype html>"
bash current/deploy/service.sh probe
systemctl --user enable --now merowl-watch.timer
