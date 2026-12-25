#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
package=build/public/openswarm
archive=$(node --input-type=module - "$package" <<'NODE'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const folder = process.argv[2]
const { release, sha256 } = JSON.parse(readFileSync(join(folder, 'current.json'), 'utf8'))
if (!/^[a-f0-9]{64}$/.test(release)) throw new Error('Invalid release directory')
const archive = join(folder, release, 'git-swarm.tgz')
if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== sha256)
  throw new Error('Invalid CLI release. Rebuild OpenSwarm.')
console.log(archive)
NODE
)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -xzf "$archive" -C "$work"
node "$work/package/cli/install.js" "$@"
