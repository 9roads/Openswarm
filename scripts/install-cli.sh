#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
if [ ! -f build/cli/install.js ]; then
  echo 'Run npm run build before installing OpenSwarm.' >&2
  exit 1
fi
exec node build/cli/install.js --local "$@"
