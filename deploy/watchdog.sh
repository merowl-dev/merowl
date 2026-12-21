#!/bin/bash
# Only user services owned by this isolated instance are eligible for recovery.
set -euo pipefail
cd "$HOME/merowl-prod"
exec 9>.install.lock
flock -n 9 || exit 0
check() { curl --fail --silent --max-time 4 "http://127.0.0.1:$1/api/v1/setup/status" >/dev/null; }
for unit in postgres redis api worker web; do
  systemctl --user is-active --quiet "merowl@$unit.service" || exit 0
done
if ! check 18081; then
  sleep 5
  check 18081 || systemctl --user try-restart merowl@api.service
elif ! check 18080; then
  sleep 5
  check 18080 || systemctl --user try-restart merowl@web.service
fi
