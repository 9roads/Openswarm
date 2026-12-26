import type { TestContext } from '@japa/runner/core'
import server from '@adonisjs/core/services/server'
import { promisify } from 'node:util'
import { execFile, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '../../cli/client.js'

// Model an existing device without consulting a real OS credential store.
export class StoredClient extends Client {
  readonly saved = { owner: randomUUID(), agent: randomUUID(), installation: randomUUID() }

  constructor(cleanup: TestContext['cleanup']) {
    super()
    const override = process.env.SWARM_TOKEN
    if (override === undefined) return
    delete process.env.SWARM_TOKEN
    cleanup(() => {
      process.env.SWARM_TOKEN = override
    })
  }

  override get account() {
    return this.saved
  }

  connected(agents: unknown[], change?: string) {
    const identity = { owner: this.saved.owner, device: this.saved.agent }
    const response = { ...identity, agents, ...(change && { [change]: randomUUID() }) }
    this.request = async <T>() => response as T
    return identity
  }
}

export function participantOrigin() {
  const address = server.getNodeServer()?.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  const host = address.family === 'IPv6' ? '[::1]' : '127.0.0.1'
  return 'http://' + host + ':' + address.port
}

export function runParticipant(
  home: string,
  token: string,
  mission: string,
  args: string[],
  profile?: string
) {
  return promisify(execFile)(
    process.execPath,
    [
      '--import',
      import.meta.resolve('@poppinss/ts-exec'),
      join(import.meta.dirname, '../../cli/openswarm.ts'),
      '--mission',
      mission,
      '--json',
      ...args,
    ],
    {
      cwd: home,
      env: {
        HOME: home,
        PATH: '',
        SWARM_API: participantOrigin(),
        SWARM_TOKEN: token,
        SWARM_AGENT: profile,
        MSB_BACKEND: 'unavailable',
      },
      timeout: 8000,
    }
  )
}

export default class DeviceCredentials {
  readonly home = mkdtempSync(join(realpathSync(tmpdir()), 'device-credentials-'))

  constructor(cleanup: TestContext['cleanup']) {
    cleanup(() => rmSync(this.home, { recursive: true, force: true }))
    // The only executable on PATH is this synthetic Git credential helper.
    writeFileSync(
      join(this.home, 'git'),
      `#!/bin/sh
set -eu
umask 077
read -r protocol
read -r host
read -r username
entry="$HOME/$protocol-$host-$username"
case "$2" in
  store) read -r password; echo "$password" > "$entry" ;;
  get) if test -f "$entry"; then /bin/cat "$entry"; fi ;;
  erase) /bin/rm "$entry" ;;
  *) exit 2 ;;
esac
`,
      { mode: 0o700 }
    )
  }

  hasGrant(origin: string) {
    return existsSync(join(this.home, new URL(origin).hostname + '.grant'))
  }

  command(name: string, env: NodeJS.ProcessEnv = {}) {
    return spawnSync(
      process.execPath,
      [
        '--import',
        import.meta.resolve('@poppinss/ts-exec'),
        '--import',
        join(import.meta.dirname, '../helpers/credential_api.mjs'),
        join(import.meta.dirname, '../../cli/openswarm.ts'),
        ...name.split(' '),
        '--json',
      ],
      {
        cwd: this.home,
        env: { HOME: this.home, PATH: this.home, ...env },
        encoding: 'utf8',
        timeout: 8000,
      }
    )
  }
}
