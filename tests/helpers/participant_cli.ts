import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { digest, type MissionInfo } from '#lib/protocol'

export const platform =
  process.platform + '-' + process.arch + (process.platform === 'linux' ? '-gnu' : '')

export function participantBinary() {
  const root = join(process.cwd(), 'public/openswarm')
  const { release } = JSON.parse(readFileSync(join(root, 'current.json'), 'utf8'))
  if (!/^[a-f0-9]{64}$/.test(release)) throw new Error('Invalid participant release')
  return join(root, release, 'openswarm-' + platform + '.bin')
}

export function deviceFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'device-fixture-'))
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'contract')
  execFileSync('sh', ['cli/go.sh', 'test', '-c', '-o', file, '.'])
  return file
}

// Generate pre-existing host registration bytes independently of the Go
// reader. API-only commands must read these without ever starting a VM.
export function registration(
  root: string,
  api: string,
  owner: string,
  info: MissionInfo,
  profiles: string[] = []
) {
  const id = digest(JSON.stringify([api, owner, info.slug]))
  const dir = join(root, 'workspaces', id)
  const policy = digest(
    JSON.stringify([
      info.repo,
      info.files,
      info.filePolicy,
      info.artifactPath,
      info.storage?.origin,
      info.storage?.bucket,
      Boolean(info.screening),
    ])
  )
  const name = 'os-' + id.slice(0, 24)
  mkdirSync(dir, { mode: 0o700, recursive: true })
  const record = { api, owner, id, policy, name, slug: info.slug, url: info.url, joined: true }
  writeFileSync(join(dir, 'registration'), JSON.stringify(record), { mode: 0o600 })
  for (const profile of profiles) {
    const journal = join(dir, 'agent-' + profile)
    mkdirSync(journal, { mode: 0o700 })
    writeFileSync(join(journal, 'joined'), JSON.stringify(name), { mode: 0o600 })
  }
  return {
    record,
    vm: join(dir, 'vm'),
    readInstructions(agent: string) {
      writeFileSync(
        join(dir, 'instructions-' + agent),
        JSON.stringify({ instructions: info.instructions }),
        {
          mode: 0o600,
        }
      )
    },
  }
}
