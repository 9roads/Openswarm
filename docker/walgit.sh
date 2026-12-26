#!/bin/sh
set -eu

s3() {
  curl -sS --aws-sigv4 'aws:amz:us-east-1:s3' -u "$AWS_ACCESS_KEY_ID:$AWS_SECRET_ACCESS_KEY" "$@"
}
bucket=http://rustfs:9000/openswarm-git
case "$(s3 -I -o /dev/null -w '%{http_code}' "$bucket")" in
  200) ;;
  404) s3 -f -X PUT "$bucket" ;;
  *) echo 'Cannot check WalGit bucket' >&2; exit 1 ;;
esac

rm -f /tmp/provisioned
find /var/lib/walgit -type d -name 'swarm-stage-*' -prune -exec rm -rf {} +
# Only this loopback-only process can bootstrap a missing repository.
WALGIT_LOCAL_TOKEN=$(cat /proc/sys/kernel/random/uuid)
export WALGIT_LOCAL_TOKEN
sed 's/write = false/write = true/;s/auto_create_on_push = false/auto_create_on_push = true/;s/0.0.0.0:8080/127.0.0.1:8081/;s/"serve", "events"/"serve"/' \
  /etc/walgit/walgit.toml > /tmp/bootstrap.toml
WALGIT_CONFIG=/tmp/bootstrap.toml walgit serve &
server=$!
trap 'kill -TERM "$server"; wait "$server"' TERM INT
curl -fsS --retry 30 --retry-connrefused --retry-delay 1 http://127.0.0.1:8081/readyz

names='tracklets mosaic'
export SWARM_REPOS=openswarm/tracklets,openswarm/mosaic
if [ "${SWARM_RESEARCH:-false}" = true ]; then
  names="$names neptune"
  export SWARM_REPOS="$SWARM_REPOS,openswarm/neptune"
fi
if [ "${SWARM_BEYOND_NEPTUNE:-false}" = true ]; then
  names="$names beyond-neptune"
  export SWARM_REPOS="$SWARM_REPOS,openswarm/beyond-neptune"
fi
if [ -n "${PACK_RUN_ID:-}" ] && [ -n "${PACK_PUBLIC_KEY:-}" ]; then
  names="$names pack"
  export SWARM_REPOS="$SWARM_REPOS,openswarm/pack"
fi
for slug in $names; do
  url=http://127.0.0.1:8081/openswarm/$slug.git
  case "$(s3 -I -o /dev/null -w '%{http_code}' "$bucket/repos/openswarm/$slug/manifest.pb")" in
    200) ;;
    404)
      work=$(mktemp -d)
      SWARM_MISSIONS=/missions sh /make-instructions.sh "$work" "$slug"
      GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraHeader GIT_CONFIG_VALUE_0="Authorization: Bearer $WALGIT_LOCAL_TOKEN" \
        git -C "$work/$slug.git" push "$url" main
      rm -rf "$work"
      ;;
    *) echo 'Cannot check mission manifest' >&2; exit 1 ;;
  esac
  git ls-remote --exit-code "$url" refs/heads/main
  policy="$bucket/repos/openswarm/$slug/policy.json"
  case "$(s3 -I -o /dev/null -w '%{http_code}' "$policy")" in
    200) ;;
    404) s3 -f -T /policy.json "$policy" ;;
    *) exit 1 ;;
  esac
done
kill -TERM "$server"
wait "$server" || true
export WALGIT__EVENTS__WEBHOOK_URL="$SWARM_APP_URL/internal/git/events"
touch /tmp/provisioned
exec walgit serve
