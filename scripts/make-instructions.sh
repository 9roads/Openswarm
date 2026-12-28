#!/bin/sh
# Bootstrap an instructions-only main in an empty directory on a trusted host.
set -eu
dest=${1:?Usage: sh scripts/make-instructions.sh DIRECTORY [tracklets|mosaic|pack|neptune|beyond-neptune]}
test -d "$dest"
case "${2:-}" in
  tracklets|mosaic|pack|neptune|beyond-neptune) names=$2 ;;
  '') names='beyond-neptune tracklets mosaic' ;;
  *) exit 2 ;;
esac
unset GIT_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_WORK_TREE
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_COUNT=0
export GIT_AUTHOR_NAME=OpenSwarm GIT_COMMITTER_NAME=OpenSwarm
export GIT_AUTHOR_EMAIL=instructions@example.invalid GIT_COMMITTER_EMAIL=instructions@example.invalid
readme=$(mktemp)
trap 'rm "$readme"' EXIT
for slug in $names; do
  source="${SWARM_MISSIONS:-missions}/$slug/fixtures/README.md"
  perl "$(dirname "$0")/check-instructions.pl" < "$source" > "$readme"
  repo="$dest/$slug.git"
  mkdir "$repo"
  git init --template= --object-format=sha1 --bare -q -b main "$repo"
  blob=$(git -C "$repo" hash-object -w --stdin < "$readme")
  tree=$(printf '100644 blob %s\tREADME.md\n' "$blob" | git -C "$repo" mktree)
  oid=$(git -C "$repo" commit-tree "$tree" -m "Publish $slug instructions")
  git -C "$repo" update-ref refs/heads/main "$oid" 0000000000000000000000000000000000000000
  printf '%s %s\n' "$slug" "$oid"
done
