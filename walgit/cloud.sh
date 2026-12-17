#!/bin/sh
# A production listener must never fall back to ordinary upstream routing.
set -eu
: "${SWARM_REPOS:?Set the exact comma-separated repository allowlist}"
: "${WALGIT__STORE__BUCKET:?Set the private Git bucket}"
case "${SWARM_APP_URL:-}" in
  https://*/*|https://*@*|https://*\?*|https://*\#*) echo 'Expected bare application origin' >&2; exit 1 ;;
  https://?*) ;;
  *) echo 'Expected HTTPS application origin' >&2; exit 1 ;;
esac
for key in "${SWARM_TICKET_KEY:-}" "${SWARM_ADMISSION_KEY:-}" "${SWARM_RPC_KEY:-}" "${WALGIT__EVENTS__WEBHOOK_SECRET:-}"; do
  test "${#key}" -ge 32 || exit 1
  case "$key" in development-only-*) exit 1;; esac
done
test "$(printf '%s\n' "$SWARM_TICKET_KEY" "$SWARM_ADMISSION_KEY" "$SWARM_RPC_KEY" "$WALGIT__EVENTS__WEBHOOK_SECRET" | sort -u | wc -l)" -eq 4
if [ -n "${SWARM_PREFIX:-}" ]; then printf '%s' "$SWARM_PREFIX" | grep -Eq '^([a-zA-Z0-9_-]+/)+$'; fi
export WALGIT_CONFIG=/etc/walgit/cloud.toml
export WALGIT__STORE__PREFIX="${SWARM_PREFIX:-}"
export WALGIT__EVENTS__WEBHOOK_URL="$SWARM_APP_URL/internal/git/events"
WALGIT_READ_TOKEN=$(cat /proc/sys/kernel/random/uuid)
export WALGIT_READ_TOKEN
find /var/lib/walgit -type d -name 'swarm-stage-*' -prune -exec rm -rf {} +
sh /usr/local/share/check-sandbox.sh
exec walgit serve
