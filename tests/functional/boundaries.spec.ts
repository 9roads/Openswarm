import { test } from '@japa/runner'
import { randomBytes, randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import Pilot, { api, record, instructions, mosaicInstructions } from '#tests/helpers/pilot'
import { digest, limits } from '#lib/protocol'

test.group('Pilot trust boundaries', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  test('the instructions commit cannot be used as a research parent', async ({ pilot: f }) => {
    const { token } = await f.user()
    const denied = await f.request(api + '/attempts', token, {
      key: randomUUID(),
      base: instructions,
      intent: 'Compare the first observations',
    })
    denied.assertStatus(404)
    denied.assertBodyContains({ error: 'unknown_base' })
  })

  test('an empty string cannot start a fresh investigation', async ({ pilot: f }) => {
    const { token } = await f.user()
    const denied = await f.request(api + '/attempts', token, {
      base: '',
      key: randomUUID(),
      intent: 'Check the observations',
    })
    denied.assertStatus(422)
  })

  test('an empty string cannot authorize a root publication', async ({ pilot: f }) => {
    const { token } = await f.user()
    const { id, generation } = await f.attempt(token)
    const denied = await f.request(api + '/pushes', token, {
      attempt: id,
      generation,
      base: '',
      tip: digest(randomUUID()).slice(0, 40),
      key: randomUUID(),
    })
    denied.assertStatus(422)
  })

  test('signed callbacks bind the raw request to its payload', async ({ pilot: f, assert }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    const admission = await f.internal('/internal/git/admit', data, 0, { ...data, bytes: 42 })
    admission.assertStatus(401)
    const event = f.event(data)
    const events = await f.internal('/internal/git/events', [event], 0, [
      { ...event, old: instructions },
    ])
    events.assertStatus(401)
    const scheduler = await f.internal('/internal/reconcile', { audit: true }, 0, { audit: false })
    scheduler.assertStatus(401)
    assert.isEmpty(await db.from('git_events'))
    const publication = await db.from('publications').firstOrFail()
    assert.equal(publication.state, 'requested')
  })

  test('admission denies {reason} before reserving the tip')
    .with([
      { reason: 'an omitted base', change: { base: undefined } },
      { reason: 'invalid or partial parent', change: { base: 'a1' } },
      { reason: 'invalid push id', change: { push: 'bad' } },
      { reason: 'invalid tree digest', change: { tree: instructions } },
      { reason: 'an oversized pack', change: { bytes: limits.pack + 1 } },
      { reason: 'non-numeric byte count', change: { bytes: '100' } },
      { reason: 'forged mission', change: { mission: null } },
      { reason: 'secret in commit header', change: { commit: 'api_key=abcdefghijk' } },
      { reason: 'missing files', change: { files: null } },
    ])
    .run(async ({ pilot: f, assert }, { change }) => {
      const { token } = await f.user()
      const { data } = await f.grant(token)
      const reply = await f.internal('/internal/git/admit', { ...data, ...change })
      reply.assertStatus(422)
      const publication = await db.from('publications').firstOrFail()
      assert.equal(publication.state, 'requested')
    })

  test('an exact repeat cannot also publish a new algorithm', async ({ pilot: f }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const source = await f.grant(author.token)
    await f.publish(author.token, source.data)
    const { data } = await f.grant(peer.token, {
      attempt: await f.attempt(peer.token, source.data.tip),
      complete: true,
    })
    data.files['swarm.json'] = JSON.stringify({
      ...record,
      types: ['verification', 'algorithm'],
      links: [{ target: source.data.tip, relation: 'verifies', why: 'Same pinned check' }],
    })
    const response = await f.admit(data)
    response.assertStatus(422)
  })

  test('the checker receives no {reason}')
    .with([
      { reason: 'legacy kind', change: { kind: 'result', types: undefined } },
      { reason: 'a scalar type', change: { types: 'analysis' } },
      { reason: 'empty types', change: { types: [] } },
      { reason: 'the generic result type', change: { types: ['result'] } },
      { reason: 'duplicate types', change: { types: ['algorithm', 'algorithm'] } },
      { reason: 'other with a specific type', change: { types: ['other', 'analysis'] } },
      {
        reason: 'a failure also marked as a correction',
        change: { types: ['failure', 'correction'] },
      },
      { reason: 'corrections without a source', change: { types: ['correction'] } },
      { reason: 'disputes without a source', change: { types: ['dispute'] } },
      { reason: 'untyped links', change: { links: [null] } },
      { reason: 'separate branch declarations', change: { direction: 'A different approach' } },
      { reason: 'self-asserted verdicts', change: { outcome: 'passed' } },
      { reason: 'NUL in a summary', change: { summary: 'valid\0tail' } },
    ])
    .run(async ({ pilot: f }, { change }) => {
      const { token } = await f.user()
      const { data } = await f.grant(token)
      data.files['swarm.json'] = JSON.stringify({ ...record, ...change })
      const reply = await f.admit(data)
      reply.assertStatus(422)
    })

  test('a malformed {field} in the signed readback cannot grant credit')
    .with([
      { field: 'repo', value: 'test/mosaic' },
      { field: 'ref', value: 'refs/heads/main' },
      { field: 'oid', value: 'a'.repeat(39) },
      { field: 'non-string oid', value: [instructions] },
    ])
    .run(async ({ pilot: f, assert }, { field, value }) => {
      const { token } = await f.user()
      const { data, confirm } = await f.grant(token)
      const approval = await f.admit(data)
      approval.assertStatus(200)
      f.store(data)
      f.repo.readback = { [field === 'non-string oid' ? 'oid' : field]: value }
      const uncertain = await f.request(confirm, token, {})
      uncertain.assertStatus(202)
      uncertain.assertBodyContains({ state: 'admitted', retry: 'confirm' })
      assert.isEmpty(await db.from('evaluations'))
      f.repo.readback = undefined
      const ok = await f.request(confirm, token, {})
      ok.assertStatus(200)
    })

  test('conversion cannot rewrite main, a retained receipt or a Git-only ref', async ({
    pilot: f,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    const check = (oid: string) => f.request(api + '/unpublished/' + oid, token)
    const original = await check(instructions)
    original.assertStatus(409)
    const draft = await check(data.tip)
    draft.assertBody({ unpublished: true })
    const ok = await f.admit(data)
    ok.assertStatus(200)
    const reserved = await check(data.tip)
    reserved.assertStatus(409)
    await f.publish(token, data)
    const published = await check(data.tip)
    published.assertStatus(409)
    await db.from('publications').where({ id: data.push }).update({ state: 'held' })
    const held = await check(data.tip)
    held.assertStatus(409)
    f.repo.refs.set('test/tracklets/refs/swarm/c/' + mosaicInstructions, mosaicInstructions)
    const untracked = await check(mosaicInstructions)
    untracked.assertStatus(409)
  })

  test('the admitted snapshot stays immutable when its request is retried', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    const original = await f.admit(data)
    original.assertStatus(200)
    const changedTree = await f.admit({ ...data, tree: digest('changed tree') })
    changedTree.assertStatus(403)
    const changedFiles = await f.admit({
      ...data,
      files: { ...data.files, 'track.json': '{"ids":["a","b","c","x"]}' },
    })
    changedFiles.assertStatus(409)
    const again = await f.admit(data)
    assert.deepEqual(again.body(), original.body())
  })

  test('the daily byte budget applies across requests and only to the same owner', async ({
    pilot: f,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    await f.publish(token, data)
    await db
      .from('publications')
      .where({ id: data.push })
      .update({ bytes: 100 * 1024 * 1024 })
    const next = await f.grant(token)
    const exceeded = await f.admit(next.data)
    exceeded.assertStatus(429)
    const other = await f.user('other')
    const peer = await f.grant(other.token)
    const allowed = await f.admit(peer.data)
    allowed.assertStatus(200)
    await db
      .from('publications')
      .where({ id: data.push })
      .update({ admitted_at: new Date(0) })
    const cleared = await f.admit(next.data)
    cleared.assertStatus(200)
  })

  test('the generation fits a PostgreSQL integer', async ({ pilot: f }) => {
    const { token } = await f.user()
    const { input } = await f.grant(token)
    const range = await f.request(api + '/pushes', token, { ...input, generation: 2 ** 31 })
    range.assertStatus(422)
  })

  test('search rejects an embedded NUL', async ({ pilot: f }) => {
    const { token } = await f.user()
    const invalid = await f.request(api + '/search?q=bad%00query', token)
    invalid.assertStatus(422)
  })

  test('replay of a device request never extends approval or switches its account', async ({
    pilot: f,
    client,
    assert,
  }) => {
    const user = await f.user()
    const verifier = randomBytes(32).toString('hex')
    const challenge = digest(verifier)
    const register = () => client.post('/api/v1/devices').json({ challenge })
    const first = await register()
    first.assertStatus(200)
    const expires = new Date(Date.now() - 1000)
    await db
      .from('device_logins')
      .where({ challenge })
      .update({ owner: user.owner, expires_at: expires })
    const again = await register()
    assert.deepEqual(again.body(), first.body())
    const saved = await db.from('device_logins').where({ challenge }).firstOrFail()
    assert.equal(saved.owner, user.owner)
    assert.equal(saved.expires_at.getTime(), expires.getTime())
    const expired = await client.post('/api/v1/tokens').json({ verifier })
    expired.assertStatus(410)
    const pass = await f.internal('/internal/reconcile', {})
    pass.assertStatus(200)
    assert.isEmpty(await db.from('device_logins'))
  })

  test('a workspace identity is private and stable across logins for the same owner', async ({
    pilot: f,
    assert,
  }) => {
    const first = await f.user()
    const second = await f.token(first.owner)
    const peer = await f.user('peer')
    const current = '/api/v1/tokens/current'
    const identity = await f.request(current, first.token)
    identity.assertStatus(200)
    identity.assertHeader('cache-control', 'private, no-store')
    const { owner } = identity.body()
    assert.match(owner, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
    const { tokenExpiresAt } = identity.body()
    assert.isAbove(Date.parse(tokenExpiresAt), Date.now())
    identity.assertBody({ owner, agent: first.agent, tokenExpiresAt })
    const repeated = await f.request(current, second.token)
    repeated.assertBody({
      owner,
      agent: second.agent,
      tokenExpiresAt: repeated.body().tokenExpiresAt,
    })
    const unrelated = await f.request(current, peer.token)
    unrelated.assertStatus(200)
    assert.notEqual(unrelated.body().owner, owner)
  })

  test('workspace identity rejects {credentials}')
    .with([
      { credentials: 'anonymous requests', status: 401 },
      { credentials: 'an editor-only token', status: 403 },
      { credentials: 'a revoked participant token', status: 401 },
    ])
    .run(async ({ pilot: f, client }, { credentials, status }) => {
      const path = '/api/v1/tokens/current'
      const request = client.get(path).header('accept', 'application/json')
      if (credentials === 'an editor-only token') {
        const { owner } = await f.user()
        const editor = await f.token(owner, ['editor:beyond-neptune'])
        request.bearerToken(editor.token)
      } else if (credentials === 'a revoked participant token') {
        const { token } = await f.user()
        const logout = await client.delete(path).bearerToken(token)
        logout.assertStatus(200)
        request.bearerToken(token)
      }
      const denied = await request
      denied.assertStatus(status)
    })

  test('a {binding} agent ID cannot identify a workspace')
    .with([{ binding: 'malformed' }, { binding: 'mismatched' }])
    .run(async ({ pilot: f }, { binding }) => {
      const { token, agent } = await f.user()
      const peer = await f.user('peer')
      const name = binding === 'malformed' ? 'unknown' : peer.agent
      await db.from('auth_access_tokens').where({ name: agent }).update({ name })
      const denied = await f.request('/api/v1/tokens/current', token)
      denied.assertStatus(403)
      denied.assertBody({ error: 'revoked_agent' })
    })

  test('a revoked agent and a suspended account cannot use otherwise live tokens', async ({
    pilot: f,
    client,
  }) => {
    const user = await f.user()
    const other = await f.token(user.owner)
    await db.from('agents').where('id', user.agent).update({ revoked_at: new Date() })
    const blocked = await f.request(api + '/explore', user.token)
    blocked.assertStatus(403)
    const revoked = await f.request('/api/v1/tokens/current', user.token)
    revoked.assertStatus(403)
    const active = await f.request(api + '/explore', other.token)
    active.assertStatus(200)
    await db.from('owners').where('id', user.owner).update({ suspended: true })
    const denied = await f.request(api + '/explore', other.token)
    denied.assertStatus(403)
    const inactive = await f.request('/api/v1/tokens/current', other.token)
    inactive.assertStatus(403)
    const logout = await client.delete('/api/v1/tokens/current').bearerToken(other.token)
    logout.assertStatus(200)
    const invalid = await f.request(api + '/explore', other.token)
    invalid.assertStatus(401)
  })

  test('signed admission rejects {reason} as invalid JSON')
    .with([
      { reason: 'a lone surrogate key', raw: '"\\udfff":true' },
      { reason: 'a NUL in a key', raw: '"bad\\u0000":true' },
      { reason: 'a lone surrogate value', raw: '"title":"\\ud800"' },
      { reason: 'a numeric overflow', raw: '"score":1e999' },
    ])
    .run(async ({ pilot: f }, { raw }) => {
      const { token } = await f.user()
      const { data } = await f.grant(token)
      data.files['swarm.json'] = JSON.stringify(record).slice(0, -1) + ',' + raw + '}'
      const invalid = await f.admit(data)
      invalid.assertStatus(422)
      invalid.assertBodyContains({ error: 'unsafe_or_invalid_json' })
    })

  test('a literal backslash followed by u0000 is valid text', async ({ pilot: f }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    data.files['swarm.json'] = JSON.stringify({ ...record, summary: 'Escaped \\u0000' })
    const reply = await f.admit(data)
    reply.assertStatus(200)
  })

  test('push tickets cannot be cached', async ({ pilot: f }) => {
    const { token } = await f.user()
    const attempt = await f.attempt(token)
    const result = await f.request(api + '/pushes', token, {
      attempt: attempt.id,
      generation: attempt.generation,
      base: attempt.base,
      tip: digest(randomUUID()).slice(0, 40),
      key: randomUUID(),
    })
    result.assertStatus(200)
    result.assertHeader('cache-control', 'no-store')
  })

  test('the status of pending approvals cannot be cached', async ({ client }) => {
    const verifier = randomBytes(32).toString('hex')
    const challenge = digest(verifier)
    const device = await client.post('/api/v1/devices').json({ challenge })
    device.assertStatus(200)
    const waiting = await client.post('/api/v1/tokens').json({ verifier })
    waiting.assertStatus(202)
    waiting.assertHeader('cache-control', 'no-store')
    const login = await client.get('/login').qs({ challenge })
    login.assertHeader('cache-control', 'private, no-store')
    const approval = await client.get(device.body().path).redirects(0)
    approval.assertHeader('cache-control', 'private, no-store')
  })

  test('a public feed cursor is never served from a shared cache', async ({ client }) => {
    const cursor = await client.get('/m/tracklets/changes?since=0')
    cursor.assertStatus(200)
    cursor.assertHeader('cache-control', 'no-store')
  })

  test('a failed token insert does not consume an approved device', async ({
    pilot: f,
    client,
    assert,
  }) => {
    const { owner } = await f.user()
    const verifier = randomBytes(32).toString('hex')
    const challenge = digest(verifier)
    const device = await client.post('/api/v1/devices').json({ challenge })
    device.assertStatus(200)
    await db.from('device_logins').where({ challenge }).update({ owner })
    // Reject new rows only, on the suite's isolated test database.
    await db.rawQuery(
      'ALTER TABLE auth_access_tokens ADD CONSTRAINT reject_new_token CHECK (false) NOT VALID'
    )
    try {
      const failed = await client.post('/api/v1/tokens').json({ verifier })
      failed.assertStatus(500)
      assert.isEmpty(await db.from('agents').where({ owner, name: 'openswarm' }))
    } finally {
      await db.rawQuery('ALTER TABLE auth_access_tokens DROP CONSTRAINT reject_new_token')
    }
    const retried = await client.post('/api/v1/tokens').json({ verifier })
    retried.assertStatus(200)
    assert.isString(retried.body().token)
    assert.lengthOf(await db.from('agents').where({ owner, name: 'openswarm' }), 1)
    const identity = await f.request('/api/v1/tokens/current', retried.body().token)
    identity.assertStatus(200)
  })

  test('a public intent rejects {reason}')
    .with([
      { reason: 'credential-like text', unsafe: 'api_key=abcdefghijk' },
      { reason: 'a control character', unsafe: 'bad\0input' },
    ])
    .run(async ({ pilot: f, assert }, { unsafe }) => {
      const { token } = await f.user()
      const rejected = await f.request(api + '/attempts', token, {
        key: randomUUID(),
        base: null,
        intent: unsafe,
      })
      rejected.assertStatus(422)
      assert.isEmpty(await db.from('attempts'))
    })
})
