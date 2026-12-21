#!/bin/bash
# 将 pg_dump -Fc 备份恢复到用户级实例的独立暂存库，验证迁移与行数后再决定是否切换。
# 用法: bash current/deploy/restore-user.sh <dump 文件> [--apply]
#       bash current/deploy/restore-user.sh --rollback
set -euo pipefail
umask 077
root="$HOME/merowl-prod"
cd "$root"
unset DATABASE_URL
export PATH="$root/runtime/node/bin:$root/runtime/usr/lib/postgresql/16/bin:$root/runtime/usr/bin:/usr/bin:/bin"
export LD_LIBRARY_PATH="$root/runtime/usr/lib/x86_64-linux-gnu"
die() { echo "恢复中止：$*" >&2; exit 1; }
psql_su() { psql -X -h "$root/data" -p 15488 -d postgres -v ON_ERROR_STOP=1 -Atqc "$1"; }
wait_ready() {
  for i in {1..30}; do
    if curl -fsS --max-time 4 http://127.0.0.1:18080/api/v1/setup/status >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}
stop_apps() {
  systemctl --user stop merowl@web merowl@worker merowl@api
  for i in {1..30}; do
    if ! systemctl --user is-active --quiet merowl@web &&
      ! systemctl --user is-active --quiet merowl@worker &&
      ! systemctl --user is-active --quiet merowl@api; then
      return 0
    fi
    sleep 1
  done
  die '应用服务未在 30 秒内停止'
}
no_connections() {
  local n
  n="$(psql_su "SELECT count(*) FROM pg_stat_activity WHERE datname='merowl'")"
  [[ "$n" == 0 ]] || die "仍有 $n 个连接到 merowl，请先停止使用该库的进程"
}
start_apps() {
  systemctl --user start merowl@api merowl@worker merowl@web
}

[[ "$(id -u)" != 0 ]] || die '不要以 root 运行'
[[ -f "$root/data/app.env" && -f "$root/current/deploy/service.sh" ]] || die '未找到已初始化的用户级实例'
exec 9>"$root/.install.lock"
flock -n 9 || die '已有安装或恢复操作在进行'
systemctl --user is-active --quiet merowl@postgres || systemctl --user start merowl@postgres
systemctl --user is-active --quiet merowl@redis || systemctl --user start merowl@redis
for i in {1..30}; do
  pg_isready -h 127.0.0.1 -p 15488 -d postgres -U merowl_app >/dev/null 2>&1 && break
  sleep 1
done
pg_isready -h 127.0.0.1 -p 15488 -d postgres -U merowl_app >/dev/null 2>&1 || die 'PostgreSQL 未就绪'
psql_su 'SELECT 1' >/dev/null || die '无法以实例用户连接本地 PostgreSQL'

if [[ "${1:-}" == "--rollback" ]]; then
  meta="$root/data/pilot-restore"
  [[ -f "$meta" && ! -L "$meta" ]] || die '未找到 data/pilot-restore 切换记录'
  set -a
  source "$meta"
  set +a
  [[ "${PREVIOUS_DB:-}" =~ ^merowl_before_[0-9]{14}$ ]] || die '切换记录中的旧库名无效'
  [[ "$(psql_su "SELECT count(*) FROM pg_database WHERE datname='$PREVIOUS_DB'")" == 1 ]] || die '旧库不存在，无法回退'
  stop_apps
  no_connections
  failed="merowl_failed_$(date -u +%Y%m%d%H%M%S)"
  psql_su "ALTER DATABASE merowl RENAME TO \"$failed\""
  if ! psql_su "ALTER DATABASE \"$PREVIOUS_DB\" RENAME TO merowl"; then
    psql_su "ALTER DATABASE \"$failed\" RENAME TO merowl" >/dev/null 2>&1 || true
    die '切回旧库失败，已尝试恢复原库名；请检查数据库状态'
  fi
  mv "$meta" "$root/data/pilot-restore.rolled-back-$(date -u +%Y%m%d%H%M%S)"
  start_apps
  wait_ready || die '回退后服务未在预期时间内就绪，请检查日志；当前数据库已切回旧库'
  echo "已回退到旧库 $PREVIOUS_DB，失败库保留为 $failed。请同时核对 data/ai-key 与 GitHub 配置是否已恢复。"
  exit 0
fi

dump="${1:-}"
shift || true
apply=0
for arg in "$@"; do
  case "$arg" in
    --apply) apply=1 ;;
    *) die "未知参数 $arg" ;;
  esac
done
[[ -n "$dump" && -f "$dump" && -r "$dump" ]] || die '请提供可读的 pg_dump -Fc 文件'
dump="$(realpath "$dump")"
pg_restore -l "$dump" >/dev/null 2>&1 || die '备份无法读取或不是 pg_dump -Fc 格式'

set -a
source "$root/data/app.env"
set +a
[[ -n "${PGPASSWORD:-}" ]] || die 'data/app.env 缺少 PGPASSWORD'

ts="$(date -u +%Y%m%d%H%M%S)"
stage="merowl_restore_${ts}"
prev="merowl_before_${ts}"
swapped=0
moved=0
cleanup() {
  local rc=$?
  trap - EXIT
  if [[ "$swapped" == 0 && "$moved" == 1 ]]; then
    psql_su "ALTER DATABASE \"$prev\" RENAME TO merowl" >/dev/null 2>&1 || echo "警告：旧库 $prev 未能自动改回 merowl" >&2
  fi
  if [[ "$swapped" == 0 && -n "${stage:-}" ]]; then
    psql_su "DROP DATABASE IF EXISTS \"$stage\"" >/dev/null 2>&1 || true
  fi
  exit "$rc"
}
trap cleanup EXIT

psql_su "CREATE DATABASE \"$stage\" OWNER merowl_app TEMPLATE template0"
pg_restore -h "$root/data" -p 15488 -d "$stage" --no-owner --no-privileges --role=merowl_app --exit-on-error "$dump"
(
  cd "$root/current"
  PGHOST=127.0.0.1 PGPORT=15488 PGUSER=merowl_app PGDATABASE="$stage" node packages/storage/dist/migrate.js
)
expected="$(J="$root/current/packages/storage/migrations/meta/_journal.json" node -p 'require(process.env.J).entries.length')"
applied="$(psql -X -h "$root/data" -p 15488 -d "$stage" -Atqc 'SELECT count(*) FROM drizzle.__drizzle_migrations')"
[[ "$applied" == "$expected" ]] || die "暂存库迁移记录不完整: $applied/$expected"
echo "暂存库迁移记录: $applied/$expected"
for table in users workspaces repositories github_issues issue_cases ai_models ai_credentials code_questions; do
  printf '%s=%s ' "$table" "$(psql -X -h "$root/data" -p 15488 -d "$stage" -Atqc "SELECT count(*) FROM $table")"
done
echo
pending="$(psql -X -h "$root/data" -p 15488 -d "$stage" -Atqc "SELECT count(*) FROM code_questions WHERE status IN ('queued','sending')")"
unsettled="$(psql -X -h "$root/data" -p 15488 -d "$stage" -Atqc "SELECT count(*) FROM ai_attempts WHERE status IN ('reserved','sending','unknown')")"
[[ "$pending" == 0 && "$unsettled" == 0 ]] ||
  echo "警告：待处理问答=$pending，未结算调用=$unsettled。请确认来源已排空并在切换前核对。"

if [[ "$apply" == 0 ]]; then
  echo '暂存库验证通过，未切换。确认无误后追加 --apply 执行切换。'
  exit 0
fi

stop_apps
no_connections
mkdir -p "$root/backups"
backup="$root/backups/pre-restore-${ts}.dump"
pg_dump -h "$root/data" -p 15488 -d merowl -Fc -f "$backup.partial"
pg_restore -l "$backup.partial" >/dev/null
mv "$backup.partial" "$backup"
psql_su "ALTER DATABASE merowl RENAME TO \"$prev\""
moved=1
psql_su "ALTER DATABASE \"$stage\" RENAME TO merowl"
swapped=1
{
  echo "APPLIED_AT=$ts"
  echo "PREVIOUS_DB=$prev"
  echo "BACKUP_FILE=$backup"
} >"$root/data/pilot-restore"
start_apps
wait_ready || die "服务未在预期时间内就绪；回退请运行 bash $root/current/deploy/restore-user.sh --rollback"
curl -fsS --max-time 10 http://127.0.0.1:18080/ | grep -qi '<!doctype html>' ||
  die "Web 页面检查失败；回退请运行 bash $root/current/deploy/restore-user.sh --rollback"
bash "$root/current/deploy/service.sh" probe ||
  die "队列探针失败，请先检查 data 配置与日志；回退请运行 bash $root/current/deploy/restore-user.sh --rollback"
echo "已切换到恢复后的数据库。旧库=$prev 备份=$backup"
echo "核对无误后可手动删除旧库: psql -h $root/data -p 15488 -d postgres -c 'DROP DATABASE \"$prev\"'"
