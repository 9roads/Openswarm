import { credentialHelper } from './native.js'
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { agentName, digest, oidPattern } from '../lib/protocol.js'
import type { Receipt } from '../types/cli.js'
import type { AgentList, ParticipantIdentity } from '../types/protocol.js'
import { State, stateHome, uuid } from './workspace.js'

const originFile = join(stateHome, 'origin')
const tokenPattern = /^[!-~]{1,4096}$/
let selected: string | undefined

class MissingCredential extends Error {
  constructor(agent: string) {
    super(
      'The OS credential for device ' +
        agent +
        ' is missing. Ask an operator to revoke the old grant. Use openswarm login to authorize a new device.'
    )
  }
}

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly receipt?: Receipt,
    readonly retryAfterSeconds?: number
  ) {
    super(status + ' ' + code)
  }
}

export class Client {
  static trustedUrl(input: string) {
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
    return u
  }

  static get origin(): string {
    if (selected) return selected
    const source =
      process.env.SWARM_API ??
      (!process.env.SWARM_TOKEN && existsSync(originFile)
        ? State.read<string>(originFile)
        : 'http://127.0.0.1:3333')
    const origin = Client.trustedUrl(source)
    if (origin.pathname !== '/') throw new Error('SWARM_API must be an origin with no path')
    return (selected = origin.origin)
  }

  #token?: string
  #agent?: string

  get #file() {
    return join(stateHome, 'account-' + digest(Client.origin))
  }

  get account() {
    if (!existsSync(this.#file)) return
    const saved = State.read<ParticipantIdentity & { installation: string }>(this.#file)
    if (
      ![saved.owner, saved.agent, saved.installation].every(
        (id) => typeof id === 'string' && uuid.test(id)
      )
    )
      throw new Error('Invalid stored credential reference')
    return saved
  }

  #credential(
    action: 'get' | 'store' | 'erase',
    identity: ParticipantIdentity & { installation: string },
    token?: string
  ) {
    const origin = new URL(Client.origin)
    const username =
      'openswarm-' +
      digest(JSON.stringify([Client.origin, identity.owner, identity.agent, identity.installation]))
    const fields = [
      'protocol=' + origin.protocol.slice(0, -1),
      'host=' + origin.host,
      'username=' + username,
    ]
    if (token) fields.push('password=' + token)
    const result = spawnSync('git', [credentialHelper, action], {
      cwd: State.privateDirectory(stateHome),
      input: fields.join('\n') + '\n\n',
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 16384,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
    })
    if (result.status !== 0)
      throw new Error(
        'OS Git credential helper unavailable. Configure ' +
          credentialHelper +
          ' or set SWARM_TOKEN for this process.'
      )
    return result.stdout
      .split('\n')
      .find((line) => line.startsWith('password='))
      ?.slice(9)
  }

  #stored() {
    if (process.env.SWARM_TOKEN) return process.env.SWARM_TOKEN
    const credential = this.account
    if (!credential) return
    const token = this.#credential('get', credential)
    if (!token) throw new MissingCredential(credential.agent)
    return token
  }

  async request<T>(
    path: string,
    body?: object,
    method = body ? 'POST' : 'GET',
    anonymous = false
  ): Promise<T> {
    const url = new URL(Client.origin + '/api/v1' + path)
    if (
      !path.startsWith('/') ||
      url.origin !== Client.origin ||
      !url.pathname.startsWith('/api/v1/') ||
      url.hash
    )
      throw new Error('Unexpected API destination')
    const headers: Record<string, string> = {
      'accept': 'application/json',
      'content-type': 'application/json',
    }
    if (!anonymous) {
      this.#token ??= this.#stored()
      if (!this.#token || !tokenPattern.test(this.#token))
        throw new Error('Run openswarm login first')
      headers.authorization = 'Bearer ' + this.#token
      if (this.#agent && path.startsWith('/missions/')) headers['x-openswarm-agent'] = this.#agent
    }
    const res = await fetch(url.href, {
      method,
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
    })
    const chunks: Buffer[] = []
    let length = 0
    if (res.body)
      for await (const chunk of res.body) {
        length += chunk.byteLength
        if (res.status === 429 && length > 4096) break
        if (length > 8 * 1024 * 1024) throw new Error('API response too large')
        chunks.push(Buffer.from(chunk))
      }
    const text = Buffer.concat(chunks).toString('utf8')
    if (res.status === 429) {
      // Only a small, explicit coordinator rejection is a quota decision.
      // Treat an intermediary, a truncated body or Retry-After as throttling.
      const after = res.headers.get('retry-after')
      if (
        after === null &&
        length <= 4096 &&
        res.headers.get('content-type')?.startsWith('application/json')
      ) {
        let code: unknown
        try {
          code = JSON.parse(text)?.error
        } catch {
          /* No authoritative reason. */
        }
        if (
          typeof code === 'string' &&
          ['agent_limit', 'active_limit', 'pending_limit', 'artifact_quota', 'push_quota'].includes(
            code
          )
        )
          throw new RequestError(429, code)
      }
      const seconds = after && /^[1-9]\d{0,4}$/.test(after) ? Number(after) : undefined
      const error = new RequestError(429, 'rate_limited', undefined, seconds)
      error.message += seconds
        ? '. Wait at least ' + after + ' seconds before checking status.'
        : '. Wait for the rate limit to reset before checking status.'
      throw error
    }
    if (!res.ok) {
      let code = 'request_failed'
      let receipt: Receipt | undefined
      try {
        const error = JSON.parse(text)
        const detail =
          error.error ?? error.errors?.map((e: { field: string }) => e.field).join(', ')
        if (typeof detail === 'string' && /^[a-zA-Z0-9_,. -]{1,160}$/.test(detail)) code = detail
        // A conflict on confirmation can be an authoritative receipt. Retain
        // only its public fields. The publication journal must also match its tip.
        const { id, oid, state } = error
        if (
          res.status === 409 &&
          method === 'POST' &&
          typeof id === 'string' &&
          uuid.test(id) &&
          path.endsWith('/pushes/' + id + '/confirm') &&
          typeof oid === 'string' &&
          oidPattern.test(oid) &&
          ['held', 'rejected', 'unattributed'].includes(state)
        )
          receipt = {
            id,
            oid,
            state,
            ...(code !== 'request_failed' && { error: code }),
            ...(error.retry === 'review' && { retry: 'review' }),
          }
      } catch {
        /* Untrusted proxy and error pages are not diagnostics. */
      }
      throw new RequestError(res.status, code, receipt)
    }
    return JSON.parse(text) as T
  }

  // Checking a long history can consume a whole account window. Wait once
  // per cleanup GET on an explicit short Retry-After. Never retry a mutation.
  async readForRemoval<T>(path: string) {
    try {
      return await this.request<T>(path)
    } catch (error) {
      if (!(error instanceof RequestError) || error.status !== 429) throw error
      const seconds = error.retryAfterSeconds
      if (!seconds || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 60) throw error
      await delay(seconds * 1000)
      return this.request<T>(path)
    }
  }

  #verify({ owner, agent }: ParticipantIdentity, establishing = false) {
    if (
      typeof owner !== 'string' ||
      typeof agent !== 'string' ||
      !uuid.test(owner) ||
      !uuid.test(agent)
    )
      throw new Error('Invalid participant identity')
    if (!establishing && !process.env.SWARM_TOKEN) {
      const expected = this.account
      if (expected?.owner !== owner || expected.agent !== agent)
        throw new Error('Credential identity changed. Sign in again.')
    }
    return { owner, agent }
  }

  async identity(establishing = false) {
    return this.#verify(await this.request<ParticipantIdentity>('/tokens/current'), establishing)
  }

  async agents(profile?: string, connect = false): Promise<AgentList> {
    const path = profile && !connect ? '/agents?profile=' + encodeURIComponent(profile) : '/agents'
    const { owner, device, agents } = await this.request<AgentList>(
      path,
      connect ? { profile } : undefined
    )
    this.#verify({ owner, agent: device })
    if (!Array.isArray(agents)) throw new Error('Invalid agent connections')
    const ids = new Set([device])
    const names = new Set<string>()
    for (const row of agents) {
      if (
        typeof row?.profile !== 'string' ||
        !agentName.test(row.profile) ||
        names.has(row.profile) ||
        typeof row.agent !== 'string' ||
        !uuid.test(row.agent) ||
        ids.has(row.agent)
      )
        throw new Error('Invalid agent connections')
      ids.add(row.agent)
      names.add(row.profile)
    }
    return { owner, device, agents: agents.map((a) => ({ profile: a.profile, agent: a.agent })) }
  }

  // The account credential stays in the OS store. A connection only selects
  // which of this login's agents owns the lease, worktree and receipts.
  async select(profile: string, connect = false) {
    const { owner, device, agents } = await this.agents(profile, connect)
    if (!agents.length)
      throw new Error('Connect this agent with openswarm --agent ' + profile + ' join SLUG')
    if (agents.length !== 1 || agents[0].profile !== profile)
      throw new Error('Unexpected agent connection')
    this.#agent = agents[0].agent
    return { owner, device, agent: this.#agent, profile }
  }

  #remember(identity: ParticipantIdentity, token: string) {
    const entry = { ...identity, installation: randomUUID() }
    this.#credential('store', entry, token)
    try {
      if (this.#credential('get', entry) !== token)
        throw new Error('Credential verification failed')
      State.save(this.#file, entry)
    } catch (error) {
      try {
        this.#credential('erase', entry, token)
      } catch {
        /* The login flow will revoke the new grant. */
      }
      throw error
    }
  }

  async #exchange(verifier: string) {
    try {
      const result = await this.request<{ token?: unknown; state?: unknown }>(
        '/tokens',
        { verifier },
        'POST',
        true
      )
      if (result?.state === 'waiting' && result.token === undefined) return
      if (typeof result?.token === 'string' && tokenPattern.test(result.token)) return result.token
    } catch (error) {
      if (error instanceof RequestError && error.status < 500) throw error
    }
    // The server may have consumed the verifier and issued a live grant before
    // the response was lost. Polling again cannot recover the original token.
    throw new Error(
      'Device login outcome unknown. Ask an operator to check for and revoke any new device grant before retrying.'
    )
  }

  async login(json: boolean, profile?: string) {
    const login = await this.#authorize(json)
    // Keep a newly stored device credential for retries. Only switch the
    // default deployment once this entire login, including selection, succeeds.
    const connection = profile ? await this.select(profile, true) : undefined
    State.save(originFile, Client.origin)
    return { ...login, ...connection }
  }

  async #authorize(json: boolean) {
    if (process.env.SWARM_TOKEN) throw new Error('Unset SWARM_TOKEN before device login')
    State.privateDirectory(stateHome)
    const account = this.account
    let warning: string | undefined
    if (account) {
      try {
        const identity = await this.identity()
        return { authenticated: true, origin: Client.origin, ...identity }
      } catch (error) {
        if (error instanceof RequestError && error.status === 403) {
          error.message +=
            '. Saved credential kept. With the same SWARM_API, retry openswarm login when access returns or run openswarm logout to revoke it.'
          throw error
        }
        // An empty successful lookup cannot revoke the previous grant. Keep
        // its reference until a replacement has been approved and verified.
        if (error instanceof MissingCredential) warning = error.message
        else if (error instanceof RequestError && error.status === 401) {
          this.#credential('erase', account)
          unlinkSync(this.#file)
        } else throw error
      }
    }
    const verifier = randomBytes(32).toString('hex')
    const challenge = digest(verifier)
    const { path } = await this.request<{ path: string }>('/devices', { challenge }, 'POST', true)
    const url = new URL(path, Client.origin)
    if (
      url.origin !== Client.origin ||
      url.pathname !== '/authorize/' + challenge ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    )
      throw new Error('Unexpected authorization origin or device')
    process.stderr.write(
      (json
        ? JSON.stringify({ url: url.href, code: challenge.slice(0, 8), warning })
        : (warning ? warning + '\n' : '') +
          'Authorize this device at ' +
          url.href +
          ' · ' +
          challenge.slice(0, 8)) + '\n'
    )
    for (let i = 0; i < 140; i++) {
      await delay(2000)
      const token = await this.#exchange(verifier)
      if (!token) continue
      this.#token = token
      try {
        const identity = await this.identity(true)
        this.#remember(identity, token)
        return { authenticated: true, origin: Client.origin, ...identity, warning }
      } catch (error) {
        try {
          await this.request('/tokens/current', undefined, 'DELETE')
        } catch {
          throw new Error(
            'Login failed and the new device still needs revocation. Ask an operator to revoke it.'
          )
        }
        throw error
      }
    }
    throw new Error('Login expired')
  }

  async logout() {
    try {
      await this.request('/tokens/current', undefined, 'DELETE')
    } catch (error) {
      if (error instanceof RequestError && error.status === 403)
        error.message += '. Revocation unconfirmed. Retry openswarm logout with the same SWARM_API.'
      if (!(error instanceof RequestError) || error.status !== 401) throw error
    }
    if (!process.env.SWARM_TOKEN && this.account) {
      this.#credential('erase', this.account)
      unlinkSync(this.#file)
    }
    return { revoked: true }
  }
}
