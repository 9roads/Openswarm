#!/bin/sh
set -eu

# Keep the private package out of the public dependency graph.
npm install --no-save --no-audit --no-fund @adonisplus/flow@1.4.1
mkdir -p tmp
backup=$(mktemp tmp/agents.XXXXXX)
cp AGENTS.md "$backup"
trap 'mv "$backup" AGENTS.md' EXIT
node_modules/.bin/flow install --agent=codex --stack=react --package='*' --yes
cp AGENTS.md tmp/flow-guide.md
