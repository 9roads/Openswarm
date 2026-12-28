#!/bin/sh
# Development operator only. Read a reviewed README from stdin. Run a private
# authenticated listener with its own local cache and a single-use token.
set -eu
slug=${1:?Usage: sh /update-instructions.sh SLUG < README.md}
case "$slug" in
  tracklets|mosaic|pack|neptune|beyond-neptune) ;;
  *) exit 2 ;;
esac
work=$(mktemp -d)
cleanup() {
  if [ -n "${server:-}" ]; then
    kill -TERM "$server" 2>/dev/null || true
    wait "$server" || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' TERM INT
cd "$work"
perl /check-instructions.pl > README.md
# The public mission listener continues enforcing create-only contributor tickets.
unset SWARM_REPOS
# Keep the event overlap even when this private writer checkpoints.
export SWARM_RETAIN_EVENTS=1
export WALGIT__CACHE__DIR="$work/cache"
WALGIT_LOCAL_TOKEN=$(cat /proc/sys/kernel/random/uuid)
export WALGIT_LOCAL_TOKEN
sed 's/write = false/write = true/;s/principal = "local"/principal = "instruction-maintainer"/;s/0.0.0.0:8080/127.0.0.1:8082/;s/"serve", "events"/"serve"/' \
  /etc/walgit/walgit.toml > operator.toml
grep -qx 'listen = "127.0.0.1:8082"' operator.toml
RUST_LOG=warn WALGIT_CONFIG="$work/operator.toml" walgit serve </dev/null &
server=$!
url=http://127.0.0.1:8082/openswarm/$slug.git
curl -fs --retry 30 --retry-connrefused --retry-delay 1 http://127.0.0.1:8082/readyz >/dev/null || {
  echo 'Instructions writer did not become ready' >&2
  exit 1
}
kill -0 "$server"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
git init --template= --object-format=sha1 --bare -q -b main repo
git -C repo fetch --no-tags --no-recurse-submodules "$url" refs/heads/main
parent=$(git -C repo rev-parse --verify FETCH_HEAD)
blob=$(git -C repo hash-object -w --stdin < README.md)
tree=$(printf '100644 blob %s\tREADME.md\n' "$blob" | git -C repo mktree)
if [ "$tree" = "$(git -C repo rev-parse "$parent^{tree}")" ]; then
  echo "Already current at $parent"
  exit 0
fi
oid=$(git -C repo -c user.name=OpenSwarm -c user.email=instructions@example.invalid \
  commit-tree "$tree" -p "$parent" -m "Update $slug instructions")
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraHeader GIT_CONFIG_VALUE_0="Authorization: Bearer $WALGIT_LOCAL_TOKEN" \
  git -C repo -c http.followRedirects=false push "$url" "$oid:refs/heads/main"
printf '%s %s\n' "$slug" "$oid"
