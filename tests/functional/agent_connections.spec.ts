import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import ace from '@adonisjs/core/services/ace'
import limiter from '@adonisjs/limiter/services/main'
import editor from '#config/editor'
import Agent from '#models/agent'
import LfsPilot, { object } from '#tests/helpers/lfs'
import BeyondPilot, { api, mission } from '#tests/helpers/beyond'
import { deviceIdentity, screeningCommand } from '#tests/helpers/screening'
import {
  connections,
  header,
  start,
  connect,
  begin,
  submitAgent,
} from '#tests/helpers/agent_connections'

test.group('Agents sharing one account login', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    const release = await context.beyond.setup()
    const previous = editor.screening
    editor.screening = new Set([mission])
    ace.ui.switchMode('raw')
    context.beyond.repo.promote = async (name, push) => {
      context.beyond.repo.refs.set(name + '/' + push.ref, push.oid)
    }
    return () => {
      ace.ui.switchMode('normal')
      editor.screening = previous
      return release()
    }
  })
  group.teardown(async () => {
    await db.rawQuery('TRUNCATE users,missions CASCADE')
  })

  test('local agents share 1800 requests per minute within the 6000 request source limit', async ({
    beyond: f,
  }) => {
    const { token, owner } = await f.user()
    const agent = await connect(f, token, 'north')
    const budget = limiter.use({ requests: 1800, duration: '1 minute' })
    await budget.set('account_account:' + owner, 1799)
    const last = await f.request(api + '/explore', token).header(header, agent)
    last.assertStatus(200)
    last.assertHeader('x-ratelimit-limit', '6000')
    const denied = await f.request(connections, token)
    denied.assertStatus(429)
    const peer = await f.user('peer')
    const allowed = await f.request(connections, peer.token)
    allowed.assertStatus(200)
  })

  test('ten {access} agents connect, take distinct leases and share the account cap')
    .with([
      { access: 'normal', elevated: false },
      { access: 'elevated', elevated: true },
    ])
    .run(async ({ beyond: f, assert }, { elevated }) => {
      const { token } = await f.user()
      const login = await deviceIdentity(f, token)
      if (elevated) {
        const grant = await screeningCommand('grant', login)
        grant.assertSucceeded()
      }
      const profiles = Array.from({ length: 10 }, (_, index) => 'agent-' + index)
      const agents = await Promise.all(profiles.map((profile) => connect(f, token, profile)))
      assert.equal(new Set(agents).size, 10)
      const attempts = await Promise.all(agents.map((agent) => begin(f, token, agent)))
      assert.equal(new Set(attempts).size, 10)
      const overflow = await f.request(api + '/attempts', token, start())
      overflow.assertStatus(429)
      overflow.assertBodyContains({ error: 'active_limit' })
    })

  test('the private connection list reports the same expiry as the device login', async ({
    beyond: f,
  }) => {
    const { token } = await f.user()
    const login = await deviceIdentity(f, token)
    const south = await connect(f, token, 'south')
    const north = await connect(f, token, 'north')
    const current = await f.request('/api/v1/tokens/current', token)
    const listed = await f.request(connections, token)
    listed.assertStatus(200)
    listed.assertHeader('cache-control', 'private, no-store')
    listed.assertBody({
      owner: login.owner,
      device: login.agent,
      tokenExpiresAt: current.body().tokenExpiresAt,
      agents: [
        { profile: 'north', agent: north },
        { profile: 'south', agent: south },
      ],
    })
  })

  test('agent {profile} inherits {access} screening from the account')
    .with([
      { profile: 'first', access: 'normal', elevated: false },
      { profile: 'last', access: 'normal', elevated: false },
      { profile: 'first', access: 'elevated', elevated: true },
      { profile: 'last', access: 'elevated', elevated: true },
    ])
    .run(async ({ beyond: f }, { profile, elevated }) => {
      const { token } = await f.user()
      const first = await connect(f, token, 'first')
      if (elevated) {
        const grant = await screeningCommand('grant', await deviceIdentity(f, token))
        grant.assertSucceeded()
      }
      const last = await connect(f, token, 'last')
      const agent = profile === 'first' ? first : last
      const attempt = await begin(f, token, agent)
      const { receipt } = await submitAgent(f, token, agent, attempt)
      if (elevated) receipt.assertBodyContains({ state: 'published', screeningSkipped: true })
      else receipt.assertBodyContains({ state: 'pending' })
    })

  test('a sibling agent cannot resume a lease on the same login', async ({ beyond: f }) => {
    const { token } = await f.user()
    const north = await connect(f, token, 'north')
    const south = await connect(f, token, 'south')
    const id = await begin(f, token, north)
    const wrong = await f
      .request(api + '/attempts/' + id + '/resume', token, {})
      .header(header, south)
    wrong.assertStatus(403)
  })

  test('a sibling agent cannot read a {$self} receipt on the same login')
    .with(['pending', 'published'])
    .run(async ({ beyond: f }, state) => {
      const { token } = await f.user()
      if (state === 'published') {
        const grant = await screeningCommand('grant', await deviceIdentity(f, token))
        grant.assertSucceeded()
      }
      const north = await connect(f, token, 'north')
      const south = await connect(f, token, 'south')
      const { receipt } = await submitAgent(f, token, north, await begin(f, token, north))
      receipt.assertBodyContains({ state })
      const path = api + '/pushes/' + receipt.body().id
      const privateReceipt = await f.request(path, token).header(header, north)
      privateReceipt.assertStatus(200)
      const hidden = await f.request(path, token).header(header, south)
      hidden.assertStatus(404)
    })

  test('a malformed recovery query is rejected for a {$self} receipt')
    .with(['private', 'sibling', 'missing'])
    .run(async ({ beyond: f }, kind) => {
      const { token } = await f.user()
      const north = await connect(f, token, 'north')
      const { receipt } = await submitAgent(f, token, north, await begin(f, token, north))
      receipt.assertStatus(202)
      const agent = kind === 'sibling' ? await connect(f, token, 'south') : north
      const id = kind === 'missing' ? randomUUID() : receipt.body().id
      const malformed = await f
        .request(api + '/pushes/' + id + '?attempt=wrong', token)
        .header(header, agent)
      malformed.assertStatus(422)
      malformed.assertBodyContains({ errors: [{ field: 'attempt', rule: 'uuid' }] })
    })

  test('another login’s agent is refused before validating the push payload', async ({
    beyond: f,
  }) => {
    const { token, owner } = await f.user()
    const north = await connect(f, token, 'north')
    const other = await f.token(owner)
    const denied = await f.request(api + '/pushes', other.token, {}).header(header, north)
    denied.assertStatus(403)
    denied.assertBody({ error: 'revoked_agent' })
  })

  test('concurrent joins with one name converge on a single connection', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const devices = await Promise.all(Array.from({ length: 6 }, () => connect(f, token, 'north')))
    assert.equal(new Set(devices).size, 1)
  })

  test('looking up a {kind} agent returns only the exact match')
    .with([
      { kind: 'known', profile: 'north' },
      { kind: 'missing', profile: 'unknown' },
    ])
    .run(async ({ beyond: f, assert }, { profile }) => {
      const { token } = await f.user()
      const agent = await connect(f, token, 'north')
      await connect(f, token, 'south')
      const lookup = await f.request(connections + '?profile=' + profile, token)
      lookup.assertStatus(200)
      assert.deepEqual(lookup.body().agents, profile === 'north' ? [{ profile, agent }] : [])
    })

  test('a {$self} cannot select another login’s connection')
    .with(['second device', 'different account'])
    .run(async ({ beyond: f }, peer) => {
      const { token, owner } = await f.user()
      const north = await connect(f, token, 'north')
      const sibling = peer === 'second device' ? await f.token(owner) : await f.user('unrelated')
      const denied = await f.request(api, sibling.token).header(header, north)
      denied.assertStatus(403)
    })

  test('a {peer} with {count} connections sees only its own agents')
    .with(
      ['second device', 'different account'].flatMap((peer) =>
        [0, 1].map((count) => ({ peer, count }))
      )
    )
    .run(async ({ beyond: f, assert }, { peer, count }) => {
      const { token, owner } = await f.user()
      const north = await connect(f, token, 'north')
      const sibling = peer === 'second device' ? await f.token(owner) : await f.user('unrelated')
      const own = count ? await connect(f, sibling.token, 'north') : undefined
      if (own) assert.notEqual(own, north)
      const listed = await f.request(connections, sibling.token)
      listed.assertStatus(200)
      assert.deepEqual(listed.body().agents, own ? [{ profile: 'north', agent: own }] : [])
    })

  test('a device ID is never a named connection', async ({ beyond: f }) => {
    const { token, agent } = await f.user()
    const self = await f.request(api, token).header(header, agent)
    self.assertStatus(403)
  })

  test('a profile name cannot replace an agent UUID', async ({ beyond: f }) => {
    const { token } = await f.user()
    const named = await f.request(api, token).header(header, 'north')
    named.assertStatus(422)
  })

  test('{method} rejects a caller with {access}')
    .with(
      ['GET', 'POST'].flatMap((method) =>
        ['no login', 'read-only access', 'a suspended account'].map((access) => ({
          method,
          access,
        }))
      )
    )
    .run(async ({ beyond: f, client }, { method, access }) => {
      const request = (
        method === 'GET'
          ? client.get(connections)
          : client.post(connections).json({ profile: 'north' })
      ).header('accept', 'application/json')
      if (access === 'no login') {
        const result = await request
        result.assertStatus(401)
        return
      }
      const { owner, token } = await f.user()
      if (access === 'a suspended account')
        await db.from('owners').where({ id: owner }).update({ suspended: true })
      const credential =
        access === 'read-only access' ? await f.token(owner, ['inspect']) : { token }
      const result = await request.bearerToken(credential.token)
      result.assertStatus(403)
    })

  test('{method} rejects the malformed agent name {profile}')
    .with(
      ['../escape', 'North', 'a'.repeat(33), 'name:moderate', 'two names'].flatMap((profile) =>
        ['GET', 'POST'].map((method) => ({ profile, method }))
      )
    )
    .run(async ({ beyond: f }, { profile, method }) => {
      const { token } = await f.user()
      const result =
        method === 'POST'
          ? await f.request(connections, token, { profile })
          : await f.request(connections + '?profile=' + encodeURIComponent(profile), token)
      result.assertStatus(422)
    })

  test('a {$self} connection cannot be reactivated by repeating its name')
    .with(['revoked', 'duplicate'])
    .run(async ({ beyond: f }, reason) => {
      const { owner, agent, token } = await f.user()
      const id = await connect(f, token, 'north')
      if (reason === 'revoked')
        await db.from('agents').where({ id }).update({ revoked_at: new Date() })
      else await db.table('agents').insert({ owner, name: Agent.prefix(agent) + 'north' })
      const refused = await f.request(connections, token, { profile: 'north' })
      refused.assertStatus(403)
      refused.assertBodyContains({ error: 'revoked_agent' })
    })

  test('only the 65th name on the same login exceeds the connection cap', async ({
    beyond: f,
    assert,
  }) => {
    const { token, agent, owner } = await f.user()
    await db.table('agents').multiInsert(
      Array.from({ length: 63 }, (_, index) => ({
        owner,
        name: Agent.prefix(agent) + 'agent-' + index,
      }))
    )
    const last = await connect(f, token, 'last')
    const extra = await f.request(connections, token, { profile: 'another' })
    extra.assertStatus(429)
    extra.assertBodyContains({ error: 'agent_limit' })
    assert.equal(await connect(f, token, 'last'), last)
    const sibling = await f.token(owner)
    assert.notEqual(await connect(f, sibling.token, 'last'), last)
  })

  test('a join waiting behind logout cannot create a new connection', async ({
    beyond: f,
    client,
  }) => {
    const { token, agent } = await f.user()
    const barrier = await db.transaction()
    let logout
    let registration
    try {
      // Queue logout first, then let the join authenticate while the device is still visible.
      await barrier.from('agents').where('id', agent).forUpdate().firstOrFail()
      logout = client.delete('/api/v1/tokens/current').bearerToken(token).send()
      const deadline = Date.now() + 5000
      while (true) {
        const {
          rows: [writer],
        } = await barrier.rawQuery(
          `SELECT EXISTS (
             SELECT 1 FROM pg_locks waiter
             WHERE NOT waiter.granted AND revoker.pid=ANY(pg_blocking_pids(waiter.pid))
           ) AS waiting
           FROM pg_locks revoker
           WHERE NOT revoker.granted AND pg_backend_pid()=ANY(pg_blocking_pids(revoker.pid))
           ORDER BY waiting DESC LIMIT 1`
        )
        if (registration && writer?.waiting) break
        if (writer && !registration)
          registration = f.request(connections, token, { profile: 'north' }).send()
        if (Date.now() > deadline) throw new Error('Registration did not queue behind logout')
      }
    } finally {
      await barrier.rollback()
      await Promise.all([logout, registration])
    }
    const revoked = await logout
    revoked.assertStatus(200)
    const denied = await registration
    denied.assertStatus(403)
    denied.assertBody({ error: 'revoked_agent' })
  })

  test('logout ends every connection on this login only', async ({ beyond: f, client }) => {
    const { token, owner } = await f.user()
    const sibling = await f.token(owner)
    const north = await connect(f, token, 'north')
    const south = await connect(f, token, 'south')
    const other = await connect(f, sibling.token, 'north')
    const logout = await client.delete('/api/v1/tokens/current').bearerToken(token)
    logout.assertStatus(200)
    for (const agent of [north, south]) {
      const revoked = await f.request(api, token).header(header, agent)
      revoked.assertStatus(401)
    }
    const active = await f.request(api, sibling.token).header(header, other)
    active.assertStatus(200)
  })

  test('Git LFS rejects a named agent’s grant after logout while another login stays active', async ({
    beyond: f,
    client,
  }) => {
    const { token, owner } = await f.user()
    const sibling = await f.token(owner)
    const north = await connect(f, token, 'north')
    const other = await connect(f, sibling.token, 'north')
    const path = api + '/lfs/credentials'
    const credential = await f.request(path, token, { operation: 'download' }).header(header, north)
    credential.assertStatus(200)
    const peer = await f
      .request(path, sibling.token, { operation: 'download' })
      .header(header, other)
    peer.assertStatus(200)
    const lfs = new LfsPilot(client)
    const input = { operation: 'download', objects: [object] }
    const before = await lfs.batch(credential.body().token, input, api)
    before.assertStatus(200)
    const logout = await client.delete('/api/v1/tokens/current').bearerToken(token)
    logout.assertStatus(200)
    const rejected = await lfs.batch(credential.body().token, input, api)
    rejected.assertStatus(401)
    const active = await lfs.batch(peer.body().token, input, api)
    active.assertStatus(200)
  })
})
