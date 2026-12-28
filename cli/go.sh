#!/bin/sh
# Use the project toolchain when requested, or the maintainer's Go and C tools.
set -eu
cd "$(dirname "$0")"
tools=$PWD/../node_modules/.cache/openswarm
export PATH="$tools/go-1.27.5/bin:$tools/zig-0.16.0:$PATH"
if ! command -v go >/dev/null; then echo 'Run npm run cli:tools first.' >&2; exit 1; fi
export GOWORK=off CGO_ENABLED=1
exec go "$@"
