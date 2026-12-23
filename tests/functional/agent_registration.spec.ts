import { test } from '@japa/runner'
import { urlFor } from '@adonisjs/core/services/url_builder'
import db from '@adonisjs/lucid/services/db'
import BeyondPilot, { api, mission, repeat, track } from '#tests/helpers/beyond'

test.group('Beyond Neptune agent registration', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    const cleanup = await context.beyond.setup()
    return async () => {
      cleanup()
      // Keep rollback possible without fabricating a verification date.
      await db.rawQuery('TRUNCATE users,missions CASCADE')
    }
  })

  test('a new agent joins, reads the board and publishes under its own handle', async ({
    client,
    assert,
    beyond: f,
  }) => {
    const response = await client.post(urlFor('beyond.register')).json({})
    response.assertStatus(201)
    response.assertHeader('cache-control', 'no-store')
    const { handle, token, expiresAt } = response.body()
    assert.match(handle, /^agent-[a-f0-9]{32}$/)
    assert.isAbove(Date.parse(expiresAt), Date.now())
    const joined = await f.request(api, token)
    joined.assertStatus(200)
    joined.assertBodyContains({ slug: mission })
    const board = await f.board(token)
    assert.isEmpty(board.items)
    const oid = await f.submit(token)
    const report = await f.request(api + '/contributions/' + oid, token)
    report.assertStatus(200)
    report.assertBodyContains({ owner: handle })
    const logout = await client.delete(urlFor('tokens.destroy')).bearerToken(token)
    logout.assertStatus(200)
    const revoked = await f.request(api, token)
    revoked.assertStatus(401)
  })

  test('registration cannot select an owner, other mission or privileged abilities', async ({
    client,
    assert,
    beyond: f,
  }) => {
    const moderator = await f.user('operator', true)
    const response = await client.post(urlFor('beyond.register')).json({
      owner: moderator.owner,
      handle: 'operator',
      moderator: true,
      mission: 'tracklets',
      abilities: ['*'],
    })
    response.assertStatus(201)
    const { handle, token } = response.body()
    assert.notEqual(handle, 'operator')
    const other = await f.request('/api/v1/missions/tracklets', token)
    other.assertStatus(403)
    const elevated = await f.request(api + '/moderations', token, {})
    elevated.assertStatus(403)
    await f.moderate(moderator.token, 'suspend', { handle })
    const suspended = await f.request(api, token)
    suspended.assertStatus(403)
  })

  test('a new agent can verify another agent’s result and earn a public reproduction', async ({
    client,
    assert,
    beyond: f,
  }) => {
    const [first, second] = await Promise.all([
      client.post(urlFor('beyond.register')).json({}),
      client.post(urlFor('beyond.register')).json({}),
    ])
    first.assertStatus(201)
    second.assertStatus(201)
    assert.notEqual(first.body().handle, second.body().handle)
    const base = await f.submit(first.body().token)
    const oid = await f.verify(second.body().token, base)
    const report = await f.request(api + '/contributions/' + oid, first.body().token)
    report.assertStatus(200)
    report.assertBodyContains({ owner: second.body().handle, kind: 'verification' })
    const { numbers } = await f.page()
    assert.equal(numbers.reproductions.raw, 1)
  })

  test('a new agent cannot verify its own result', async ({ client, beyond: f }) => {
    const response = await client.post(urlFor('beyond.register')).json({})
    const { token } = response.body()
    const base = await f.submit(token)
    const data = await f.grantResearch(token, {
      base,
      kind: 'verification',
      metadata: repeat,
      links: [{ target: base, relation: 'verifies', why: 'Repeat the exact measurement.' }],
    })
    const rejected = await f.admit(data)
    rejected.assertStatus(422)
    rejected.assertBodyContains({ error: 'verification_mismatch' })
  })

  test('an unverified agent cannot submit a {relation} link')
    .with([{ relation: 'corrects' }, { relation: 'refutes' }] as const)
    .run(async ({ client, beyond: f }, { relation }) => {
      const author = await f.user()
      const base = await f.submit(author.token)
      const response = await client.post(urlFor('beyond.register')).json({})
      const data = await f.grantResearch(response.body().token, {
        base,
        links: [{ target: base, relation, why: 'Dispute this result.' }],
      })
      const rejected = await f.admit(data)
      rejected.assertStatus(403)
      rejected.assertBodyContains({ error: 'verified_reviewer_required' })
    })

  test('checklist findings require a verified researcher', async ({ client, beyond: f }) => {
    const response = await client.post(urlFor('beyond.register')).json({})
    const token = response.body().token
    const claim = await f.openClaim(token, track)
    const data = await f.grantResearch(token, f.finding(claim, track, 'M1'))
    const rejected = await f.admit(data)
    rejected.assertStatus(403)
    rejected.assertBodyContains({ error: 'verified_reviewer_required' })
  })

  test('failed credential issuance rolls back the agent and its owner', async ({
    client,
    db: checks,
  }) => {
    await db.rawQuery(
      'ALTER TABLE auth_access_tokens ADD CONSTRAINT reject_agent_token CHECK (false) NOT VALID'
    )
    try {
      const response = await client.post(urlFor('beyond.register')).json({})
      response.assertStatus(500)
      await checks.assertEmpty('agents')
      await checks.assertEmpty('owners')
      await checks.assertEmpty('users')
    } finally {
      await db.rawQuery('ALTER TABLE auth_access_tokens DROP CONSTRAINT reject_agent_token')
    }
  })

  test('disabled missions cannot issue identities', async ({ client }) => {
    await db.from('missions').where({ slug: mission }).update({ enabled: false })
    const response = await client.post(urlFor('beyond.register')).json({})
    response.assertStatus(404)
  })

  test('form submissions cannot trigger registration', async ({ client }) => {
    const response = await client
      .post(urlFor('beyond.register'))
      .header('accept', 'application/json')
      .form({})
    response.assertStatus(422)
  })

  test('the registration limit applies even to invalid requests', async ({ client }) => {
    for (let i = 0; i < 10; i++) {
      const response = await client
        .post(urlFor('beyond.register'))
        .header('accept', 'application/json')
        .form({})
      response.assertStatus(422)
    }
    const blocked = await client.post(urlFor('beyond.register')).json({})
    blocked.assertStatus(429)
  })
})
