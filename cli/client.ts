import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { digest } from '../lib/protocol.js'
import Workspace from './workspace.js'

export function createTrustedUrl(input: string) {
  const u = new URL(input)
  if (
    u.username ||
    u.password ||
    u.hash ||
    u.search ||
    (u.protocol !== 'https:' &&
      !(u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)))
  ) {
    throw new Error('Use an HTTPS origin or a loopback development URL')
  }
  return new URL(u)
}

const origin = createTrustedUrl(
  process.env.SWARM_API ?? new Workspace().record?.api ?? 'http://127.0.0.1:3333'
)
export const apiOrigin = origin.origin
export const credentialHelper =
  process.platform === 'darwin'
    ? 'credential-osxkeychain'
    : process.platform === 'win32'
      ? 'credential-manager'
      : 'credential-libsecret'

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string
  ) {
    super(`${status} ${code}`)
  }
}

export class Client {
  private credential(action: 'get' | 'store' | 'erase', token?: string) {
    const helper = credentialHelper
    const fields = [
      `protocol=${origin.protocol.slice(0, -1)}`,
      `host=${origin.host}`,
      'username=openswarm',
    ]
    if (token) fields.push('password=' + token)
    const result = spawnSync('git', [helper, action], {
      cwd: tmpdir(),
      input: fields.join('\n') + '\n\n',
      encoding: 'utf8',
      timeout: 15000,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
        SYSTEMROOT: process.env.SYSTEMROOT,
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
    })
    if (result.status !== 0)
      throw new Error(
        'OS Git credential helper unavailable. Configure ' +
          helper +
          ' or set SWARM_TOKEN for this process.'
      )
    return result.stdout
      .split('\n')
      .find((line) => line.startsWith('password='))
      ?.slice(9)
  }

  private token?: string
  async request<T>(
    path: string,
    body?: object,
    method = body ? 'POST' : 'GET',
    anonymous = false
  ): Promise<T> {
    const headers: Record<string, string> = {
      'accept': 'application/json',
      'content-type': 'application/json',
    }
    if (!anonymous) {
      this.token ??= process.env.SWARM_TOKEN || this.credential('get')
      if (!this.token) throw new Error('Run git swarm login first')
      headers.authorization = 'Bearer ' + this.token
    }
    const res = await fetch(apiOrigin + '/api/v1' + path, {
      method,
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
    })
    if (!res.ok) {
      const error = (await res.json().catch(() => ({}))) as {
        error?: string
        errors?: { field: string }[]
      }
      const code = error.error ?? error.errors?.map((e) => e.field).join(', ') ?? 'request failed'
      throw new RequestError(res.status, code)
    }
    return res.json() as Promise<T>
  }

  async login(json: boolean) {
    const verifier = randomBytes(32).toString('hex')
    const challenge = digest(verifier)
    const { path } = await this.request<{ path: string }>('/devices', { challenge }, 'POST', true)
    const url = new URL(path, origin)
    if (url.origin !== origin.origin) throw new Error('Unexpected authorization origin')
    process.stderr.write(
      (json
        ? JSON.stringify({ url: url.href, code: challenge.slice(0, 8) })
        : `Authorize this device at ${url.href} · ${challenge.slice(0, 8)}`) + '\n'
    )
    for (let i = 0; i < 140; i++) {
      await delay(2000)
      const result = await this.request<{ token?: string }>('/tokens', { verifier }, 'POST', true)
      if (!result.token) continue
      try {
        this.credential('store', result.token)
      } catch (error) {
        // Avoid leaving a live grant behind if the keychain is unavailable.
        this.token = result.token
        try {
          await this.request('/tokens/current', undefined, 'DELETE')
        } catch {
          throw new Error(
            'Credential storage and revocation failed. Ask an operator to revoke the new device.'
          )
        }
        throw error
      }
      return { authenticated: true, origin: apiOrigin }
    }
    throw new Error('Login expired')
  }

  async logout() {
    try {
      await this.request('/tokens/current', undefined, 'DELETE')
    } catch (error) {
      if (!(error instanceof RequestError) || error.status !== 401) throw error
    }
    if (!process.env.SWARM_TOKEN) this.credential('erase')
    return { revoked: true }
  }
}
