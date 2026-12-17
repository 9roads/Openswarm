set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
cd "$d"
git init -q --bare objects.git
cd objects.git
git init -q --bare scratch
git --version
id=$(printf 'hi\n'|git hash-object -w --stdin)
echo "$id" | git pack-objects --stdout > ../in.pack
cd scratch
printf "%s\n" "$d/objects.git/objects" >objects/info/alternates
export GIT_DIR="$PWD" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
env -i GIT_CONFIG_GLOBAL=/dev/null GIT_DIR="$PWD" GIT_CONFIG_NOSYSTEM=1 GIT_NO_REPLACE_OBJECTS=1 GIT_ALLOW_PROTOCOL='' PATH=/usr/bin /usr/local/bin/swarm-git -c core.hooksPath=/dev/null -c core.deltaBaseCacheLimit=8m index-pack --stdin --fix-thin --strict --rev-index --threads=1 --max-input-size=5242880 <../../in.pack
if swarm-git hash-object /etc/passwd >/dev/null 2>&1 ||
   swarm-git hash-object /proc/1/environ >/dev/null 2>&1 ||
   swarm-git hash-object /proc/self/environ >/dev/null 2>&1; then
  echo "Unexpected read from a restricted path" >&2
  exit 1
fi
# The trusted base directory must be readable but never writable by the child.
GIT_OBJECT_DIRECTORY="$d/objects.git/objects" swarm-git cat-file -e "$id"
if echo 'forbidden' | GIT_OBJECT_DIRECTORY="$d/objects.git/objects" swarm-git hash-object -w --stdin >/dev/null 2>&1; then
  echo "Unexpected write to the trusted repository" >&2
  exit 1
fi
echo 'Sandbox can stage packs, cannot write trusted objects or read credentials'
