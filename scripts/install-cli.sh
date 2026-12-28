#!/bin/sh
# Local builds only. The public bootstrap pins the same files in join.txt.
set -eu
cd "$(dirname "$0")/.."
umask 077
base=build/public/openswarm
if [ ! -f "$base/current.json" ]; then
  echo 'Run npm run build before installing OpenSwarm.' >&2
  exit 1
fi
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-arm64 ;;
  Linux-aarch64|Linux-arm64) platform=linux-arm64-gnu ;;
  Linux-x86_64) platform=linux-x64-gnu ;;
  *) echo 'Unsupported OpenSwarm platform' >&2; exit 1 ;;
esac
id=$(sed -n 's/^{"release":"\([0-9a-f]\{64\}\)"}$/\1/p' "$base/current.json")
test "${#id}" = 64
cd "$base/$id"
sha() {
  if command -v sha256sum >/dev/null; then sha256sum <"$1" | cut -c1-64
  else shasum -a 256 <"$1" | cut -c1-64; fi
}
binary=openswarm-$platform.bin
if [ "$(sha join.txt)" != "$id" ] || ! grep -Fxq "$(sha "$binary")  $binary" join.txt; then
  echo 'Invalid OpenSwarm build digest' >&2
  exit 1
fi
exec "./$binary" install --local "$@"
