import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

// This file runs only from a verified, unpacked participant release. Never
// install packages, edit shell profiles or run code from a research checkout.
const {
  values: { agent, sandbox },
} = parseArgs({
  options: {
    agent: { type: 'string' },
    sandbox: { type: 'boolean' },
  },
})
if (agent !== undefined && !['codex', 'claude', 'agents', 'manual'].includes(agent))
  throw new Error('Use --agent codex, claude, agents or manual')
if (process.platform === 'win32')
  throw new Error('Run setup in the same WSL2 Linux home as your agent')
if (!process.versions.node.startsWith('24.')) throw new Error('Install Node.js 24')
process.umask(0o077)
const source = dirname(import.meta.dirname)
if (JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).name !== 'openswarm-cli')
  throw new Error('Use the verified participant release or scripts/install-cli.sh')
const prefix = resolve(process.env.PREFIX ?? join(homedir(), '.local'))
const dest = join(prefix, 'share', 'openswarm')
const current = join(dest, 'current')
const releases = join(dest, 'releases')
const launcher = join(prefix, 'bin', 'git-swarm')
const skill = join(current, 'openswarm')
const links = new Map([[launcher, join(current, 'cli', 'git_swarm.js')]])
if (agent && agent !== 'manual') {
  const personal = agent === 'claude' ? '.claude' : '.agents'
  links.set(join(homedir(), personal, 'skills', 'openswarm'), skill)
}
for (const [file, target] of links) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (
    stat &&
    (!stat.isSymbolicLink() ||
      ![target, ...(file === launcher ? [join(dest, 'cli', 'git_swarm.js')] : [])].includes(
        readlinkSync(file)
      ))
  )
    throw new Error('Refusing to replace unrelated installation at ' + file)
}
const previous = lstatSync(current, { throwIfNoEntry: false })
if (previous && (!previous.isSymbolicLink() || dirname(readlinkSync(current)) !== releases))
  throw new Error('Unexpected OpenSwarm installation at ' + current)
mkdirSync(releases, { recursive: true })
const stage = mkdtempSync(join(releases, 'cli-'))
try {
  cpSync(source, stage, { recursive: true })
  const entry = join(stage, 'cli', 'git_swarm.js')
  chmodSync(entry, 0o700)
  const check = (command: string) =>
    execFileSync(process.execPath, [entry, command, '--json'], {
      cwd: stage,
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { PATH: process.env.PATH, HOME: homedir() },
    })
  check('--version')
  const runtime = join(homedir(), '.local', 'share', 'openswarm', 'runtime')
  if (agent || sandbox || (previous && lstatSync(runtime, { throwIfNoEntry: false })))
    check('setup')
  // Only the current link moves on subsequent installs, after all checks pass.
  for (const [file, target] of links) {
    mkdirSync(dirname(file), { recursive: true })
    if (
      lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() &&
      readlinkSync(file) === target
    )
      continue
    const temporary = file + '.' + process.pid
    symlinkSync(target, temporary)
    renameSync(temporary, file)
  }
  symlinkSync(stage, stage + '.current')
  renameSync(stage + '.current', current)
} catch (error) {
  rmSync(stage + '.current', { force: true })
  rmSync(stage, { recursive: true, force: true })
  throw error
}
console.log('Installed ' + launcher)
if (agent) console.log('OpenSwarm skill: ' + join(skill, 'SKILL.md'))
