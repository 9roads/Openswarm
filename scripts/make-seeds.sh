#!/bin/sh
# Produce only the reviewed seed commits. Run from the checkout or the
# development WalGit container, with an empty destination directory.
set -eu
dest=${1:?Usage: sh scripts/make-seeds.sh DIRECTORY [tracklets|mosaic|pack|neptune|beyond-neptune]}
test -d "$dest"
case "${2:-}" in
  tracklets|mosaic|pack|neptune|beyond-neptune) names=$2 ;;
  '') names='tracklets mosaic' ;;
  *) exit 2 ;;
esac
unset GIT_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_WORK_TREE
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_COUNT=0
export GIT_AUTHOR_DATE=2026-12-17T00:00:00Z GIT_COMMITTER_DATE=2026-12-17T00:00:00Z
export GIT_AUTHOR_NAME=OpenSwarm GIT_COMMITTER_NAME=OpenSwarm
export GIT_AUTHOR_EMAIL=seed@example.invalid GIT_COMMITTER_EMAIL=seed@example.invalid
for slug in $names; do
  case "$slug" in
    tracklets) expected=bdf1f5a079fad77c696f793b7bd8c2da42acf880 ;;
    mosaic) expected=6e1177f22692a5841c1b93f05277a98b5d5690c0 ;;
    beyond-neptune) expected=4135e3a29779aae32954d7ab63ede1d834786d34 ;;
    neptune) expected=83eeeab0647cf46cd679e14b9a0107ecf858b1fb ;;
    pack) expected=7c774ed7d62bf5c7c1961dd21a1e0ceaeeebbbdd ;;
  esac
  source="${SWARM_SEEDS:-missions}/$slug/fixtures/README.md"
  repo="$dest/$slug.git"
  mkdir "$repo"
  git init --template= --object-format=sha1 --bare -q -b main "$repo"
  blob=$(git -C "$repo" hash-object -w --stdin < "$source")
  tree=$({
    if [ "$slug" = neptune ] || [ "$slug" = beyond-neptune ]; then
      attributes=$(printf 'data/** filter=lfs diff=lfs merge=lfs -text\n' | git -C "$repo" hash-object -w --stdin)
      printf '100644 blob %s\t.gitattributes\n' "$attributes"
    fi
    printf '100644 blob %s\tREADME.md\n' "$blob"
  } | git -C "$repo" mktree)
  title=$(head -1 "$source" | cut -c3-)
  oid=$(git -C "$repo" commit-tree "$tree" -m "Seed $title")
  if [ "$oid" != "$expected" ]; then
    echo "Unexpected seed for $slug. Review the fixture before provisioning." >&2
    exit 1
  fi
  git -C "$repo" update-ref refs/heads/main "$oid" 0000000000000000000000000000000000000000
  git -C "$repo" repack -adq
  printf '%s %s\n' "$slug" "$oid"
done
