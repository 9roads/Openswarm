#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
prefix=${PREFIX:-"$HOME/.local"}
dest="$prefix/share/openswarm"
mkdir -p "$prefix/bin" "$dest/cli" "$dest/lib"
cp build/cli/*.js "$dest/cli/"
cp build/lib/protocol.js build/lib/research_tree.js build/lib/record_metadata.js "$dest/lib/"
chmod 755 "$dest/cli/git_swarm.js"
ln -sf "$dest/cli/git_swarm.js" "$prefix/bin/git-swarm"
echo "Installed $prefix/bin/git-swarm"
