#!/bin/sh
# Exercise a running development stack. Requires curl, Git and Compose.
set -eu
profile=${1:-full}
case "$profile" in
  full|services) ;;
  *) echo 'Usage: sh scripts/check-local.sh [full|services]' >&2; exit 2 ;;
esac
compose() { docker compose --profile "$profile" "$@"; }
sql() { compose exec -T postgres psql -v ON_ERROR_STOP=1 -At -U openswarm -d "$1" -c "$2"; }
instructions() { git ls-remote --exit-code "http://127.0.0.1:58080/openswarm/$1.git" refs/heads/main; }
ready() { curl -fsS http://127.0.0.1:3333/readyz | grep -q '"status":"ready"'; }

ready
before=$(instructions tracklets)
second=$(instructions mosaic)
if [ "${SWARM_RESEARCH:-false}" = true ]; then research=$(instructions neptune); fi
if [ "$(compose exec -T walgit printenv SWARM_BEYOND_NEPTUNE)" = true ]; then beyond=$(instructions beyond-neptune); fi
fixture="select id from users where email = 'researcher@example.invalid'"
user=$(sql openswarm "$fixture")
test -n "$user"
if [ "$profile" = full ]; then
  compose exec -T app npm test
else
  npm test
fi
test "$user" = "$(sql openswarm "$fixture")"
test "$(sql openswarm_test 'select current_database()')" = openswarm_test

bucket=http://127.0.0.1:54443
object=openswarm-artifacts/o/smoke-$$-$(date +%s)
url=$bucket/storage/v1/b/$object
curl -fsS -X POST --data-binary 'OpenSwarm' \
  "$bucket/upload/storage/v1/b/openswarm-artifacts/o?uploadType=media&ifGenerationMatch=0&name=${object##*/}" >/dev/null
cleanup() {
  if [ "$restarting" = yes ]; then
    compose up -d --wait
  fi
  curl -fsS -X DELETE "$url" >/dev/null
}
restarting=yes
trap cleanup EXIT
compose stop postgres
unavailable=$(curl -sS --max-time 10 -w '%{http_code}' http://127.0.0.1:3333/readyz)
test "$unavailable" = '{"status":"unavailable"}503'
compose stop
compose up -d --wait
restarting=no
ready
test "$before" = "$(instructions tracklets)"
test "$second" = "$(instructions mosaic)"
if [ -n "${research:-}" ]; then test "$research" = "$(instructions neptune)"; fi
if [ -n "${beyond:-}" ]; then test "$beyond" = "$(instructions beyond-neptune)"; fi
test "$user" = "$(sql openswarm "$fixture")"
test "$(curl -fsS "$url?alt=media")" = OpenSwarm
echo "Verified $profile restart, development fixture, artifact and Tracklets main $before and Mosaic main $second"
