import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import SwarmOwner from '../../commands/swarm_owner.js'
import ace from '@adonisjs/core/services/ace'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import config from '#config/editor'
import SwarmException from '#exceptions/swarm_exception'
import User from '#models/user'
import ArtifactVerificationService from '#services/artifact_verification_service'
import BeyondPilot, { api, mission } from '#tests/helpers/beyond'
import { begin, connect, header, submitAgent } from '#tests/helpers/agent_connections'
import TestEditor, { reservations } from '#tests/helpers/editor'
import {
  deviceIdentity,
  makeScreening,
  prepare,
  publishedSlice,
  screeningCommand,
  submit,
  trustedChild,
  trustedDevice,
  trustedSubmission,
} from '#tests/helpers/screening'

const pushes = api + '/pushes'
const review = { task: 'screening' }

test.group('Operator screening grants', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    const cleanup = await context.beyond.setup()
    // The test repository stands in for WalGit. Admission and indexing are real.
    const { repo } = context.beyond
    repo.promote = async (name, push) => {
      repo.refs.set(name + '/' + push.ref, push.oid)
    }
    return cleanup
  })
  group.teardown(async () => {
    // The existing screening history must be empty before a test rollback.
    await db.rawQuery('TRUNCATE users,missions CASCADE')
  })
  group.each.setup(({ context }) => {
    context.editor = new TestEditor(context.beyond)
    const cleanup = context.editor.setup()
    config.screening = new Set([mission])
    ace.ui.switchMode('raw')
    return () => {
      ace.ui.switchMode('normal')
      cleanup()
    }
  })

  test(
    'account creation sets {access} screening for every future agent without a device approval per agent'
  )
    .with([
      { access: 'normal', elevated: false },
      { access: 'exempt', elevated: true },
    ])
    .run(async ({ beyond: f, assert }, { elevated }) => {
      const flags = elevated ? ['--skip-screening=' + mission] : []
      const command = await ace.create(SwarmOwner, ['account@example.invalid', 'account', ...flags])
      command.prompt.trap('Initial password').replyWith(randomUUID())
      await command.exec()
      command.assertSucceeded()
      const account = await db.from('owners').where({ handle: 'account' }).first()
      assert.isFalse(account.moderator)
      const grants = await db.from('auth_access_tokens').where({ tokenable_id: account.id })
      assert.lengthOf(grants, elevated ? 1 : 0)
      if (elevated) {
        assert.equal(grants[0].type, 'screening_grant')
        assert.isNull(grants[0].expires_at)
      }
      const { token } = await f.token(account.id)
      const north = await connect(f, token, 'north')
      const south = await connect(f, token, 'south')
      const info = await Promise.all(
        [north, south].map((agent) => f.request(api, token).header(header, agent))
      )
      assert.deepEqual(
        info.map((response) => response.status()),
        [200, 200]
      )
      assert.deepEqual(
        info.map((response) => Boolean(response.body().screeningExempt)),
        [elevated, elevated]
      )
      assert.deepEqual(
        info.map((response) => response.body().screeningExemptUntil),
        [undefined, undefined]
      )
    })

  test('account creation rejects an exemption outside a screened mission before creating the user', async ({
    assert,
  }) => {
    const command = await ace.create(SwarmOwner, [
      'person@example.invalid',
      'person',
      '--skip-screening=tracklets',
    ])
    await command.exec()
    command.assertFailed()
    assert.isNull(await User.findBy('email', 'person@example.invalid'))
  })

  test('an operator can revoke a grant while the mission is disabled', async ({
    beyond: f,
    assert,
  }) => {
    const { token, identity } = await trustedDevice(f)
    const row = () => db.from('missions').where({ slug: mission })
    await row().update({ enabled: false })
    const revoke = await screeningCommand('revoke', identity)
    revoke.assertSucceeded()
    revoke.assertLogMatches(/"status":"revoked"/)
    const rejected = await screeningCommand('grant', identity)
    rejected.assertFailed()
    await row().update({ enabled: true })
    const info = await f.request(api, token)
    info.assertStatus(200)
    assert.notProperty(info.body(), 'screeningExempt')
    assert.notProperty(info.body(), 'screeningExemptUntil')
  })

  test('all logins on the account see the same grant expiry in private mission metadata', async ({
    beyond: f,
    assert,
  }) => {
    const { token, owner } = await trustedDevice(f)
    const info = await f.request(api, token)
    info.assertStatus(200)
    info.assertHeader('cache-control', 'private, no-store')
    info.assertBodyContains({ screening: true })
    assert.isTrue(Date.parse(info.body().screeningExemptUntil) > Date.now())
    const sibling = await f.token(owner)
    const other = await f.request(api, sibling.token)
    other.assertStatus(200)
    other.assertBodyContains({ screening: true })
    other.assertBodyContains({
      screeningExempt: true,
      screeningExemptUntil: info.body().screeningExemptUntil,
    })
  })

  test('a trusted contributor publishes an unscored result without an editor or a Git ticket', async ({
    beyond: f,
    assert,
  }) => {
    const { result, input } = await trustedSubmission(f)
    result.assertBodyContains({
      oid: input.tip,
      state: 'published',
      screeningSkipped: true,
      verdict: 'unscored',
      completion: 'completed',
    })
    assert.notProperty(result.body(), 'ticket')
    assert.notProperty(result.body(), 'screeningGrant')
  })

  test('a peer can immediately read a trusted publication', async ({ beyond: f, assert }) => {
    const { input } = await trustedSubmission(f)
    const peer = await f.user('peer')
    const published = await f.request(api + '/contributions/' + input.tip, peer.token)
    published.assertStatus(200)
    assert.notProperty(published.body(), 'screeningSkipped')
    assert.notProperty(published.body(), 'screeningGrant')
  })

  test('replaying a trusted push returns the same receipt and a single history entry', async ({
    beyond: f,
    assert,
  }) => {
    const { token, id, input, result } = await trustedSubmission(f)
    const retry = await f.request(pushes, token, input)
    retry.assertBody(result.body())
    const history = await f.request(pushes + '?attempt=' + id, token)
    assert.lengthOf(history.body().submissions, 1)
    assert.isTrue(history.body().submissions[0].screeningSkipped)
  })

  test('an unrelated account cannot forge an exemption with request flags or a forwarded IP', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { agent } = await trustedDevice(f)
    const sibling = await f.user('unrelated')
    const { id } = await f.start(sibling.token)
    const input = await prepare(f, sibling.token, id)
    const queued = await f
      .request(pushes, sibling.token, {
        ...input,
        agent,
        skipScreening: true,
        trusted: true,
        screeningGrant: { agent },
        snapshot: { ...input.snapshot, screeningGrant: agent },
      })
      .header('x-forwarded-for', '127.0.0.1')
    queued.assertStatus(202)
    queued.assertBodyContains({ state: 'pending' })
    const sol = await editor.join('screening')
    const lease = await f.request(reservations, sol, review)
    lease.assertBodyContains({ input: { oid: input.tip } })
    assert.notProperty(lease.body().input, 'screeningGrant')
  })

  test('a trusted login cannot read another device’s pending receipt', async ({ beyond: f }) => {
    const { token, owner } = await f.user()
    const sibling = await f.token(owner)
    const { id } = await f.start(sibling.token)
    const queued = await f.request(pushes, sibling.token, await prepare(f, sibling.token, id))
    queued.assertBodyContains({ state: 'pending' })
    const grant = await screeningCommand('grant', await deviceIdentity(f, token))
    grant.assertSucceeded()
    const hidden = await f.request(pushes + '/' + queued.body().id, token)
    hidden.assertStatus(404)
  })

  test('disabling screening keeps an earlier screened receipt out of direct recovery', async ({
    beyond: f,
  }) => {
    const { token, id, result } = await trustedSubmission(f)
    const sibling = await connect(f, token, 'south')
    config.screening.delete(mission)
    const lookup = pushes + '/' + result.body().id + '?attempt=' + id
    const denied = await f.request(lookup, token).header(header, sibling)
    denied.assertStatus(404)
    denied.assertBodyContains({ error: 'unknown_push' })
  })

  test('the exemption gives no access to editor tasks', async ({ beyond: f }) => {
    const { token } = await trustedDevice(f)
    const denied = await f.request(api + '/editor/tasks', token)
    denied.assertStatus(403)
  })

  test('an editor cannot select a contributor agent for editor tasks', async ({
    beyond: f,
    editor,
  }) => {
    const token = await editor.join('screening')
    const path = api + '/editor/tasks'
    const tasks = await f.request(path, token)
    tasks.assertStatus(200)
    const denied = await f.request(path, token).header(header, randomUUID())
    denied.assertStatus(403)
    denied.assertBodyContains({ error: 'missing_ability' })
  })

  test('the exemption gives no authority to moderate', async ({ beyond: f }) => {
    const { token } = await trustedDevice(f)
    const moderation = await f.request(api + '/moderations', token, {
      action: 'suspend',
      handle: 'peer',
    })
    moderation.assertStatus(403)
  })

  test('trusted pushes still require a snapshot', async ({ beyond: f }) => {
    const { token } = await trustedDevice(f)
    const { id } = await f.start(token)
    const input = await prepare(f, token, id)
    const missing = await f.request(pushes, token, { ...input, snapshot: undefined })
    missing.assertBody({ error: 'screening_required' })
  })

  test('trusted pushes cannot alter the submitted commit', async ({ beyond: f }) => {
    const { token } = await trustedDevice(f)
    const { id } = await f.start(token)
    const input = await prepare(f, token, id)
    const forged = await f.request(pushes, token, {
      ...input,
      snapshot: { ...input.snapshot, commit: input.snapshot.commit + 'changed' },
    })
    forged.assertStatus(422)
    const unpublished = await f.request(api + '/contributions/' + input.tip, token)
    unpublished.assertStatus(404)
  })

  test('an exemption cannot revive an expired investigation lease', async ({ beyond: f }) => {
    const { token } = await trustedDevice(f)
    const { id } = await f.start(token)
    const input = await prepare(f, token, id)
    await db
      .from('attempts')
      .where({ mission, id })
      .update({ expires_at: new Date(0) })
    const denied = await f.request(pushes, token, input)
    denied.assertStatus(409)
    denied.assertBody({ error: 'lease_lost' })
  })

  test('a mission suspension prevents use of an existing exemption', async ({ beyond: f }) => {
    const { token, identity } = await trustedDevice(f)
    const moderator = await f.user('moderator', true)
    const { id } = await f.start(token)
    const input = await prepare(f, token, id)
    await f.moderate(moderator.token, 'suspend', { handle: 'researcher' })
    const denied = await f.request(pushes, token, input)
    denied.assertStatus(403)
    const status = await screeningCommand('status', identity)
    status.assertLogMatches(/"status":"inactive"/)
  })

  test('revocation still works during suspension', async ({ beyond: f }) => {
    const { token, identity } = await trustedDevice(f)
    const moderator = await f.user('moderator', true)
    await f.moderate(moderator.token, 'suspend', { handle: 'researcher' })
    const revoke = await screeningCommand('revoke', identity)
    revoke.assertSucceeded()
    await f.moderate(moderator.token, 'reinstate', { handle: 'researcher' })
    const { id } = await f.start(token)
    const queued = await f.request(pushes, token, await prepare(f, token, id))
    queued.assertBodyContains({ state: 'pending' })
  })

  test('revocation returns the next submission in a live investigation to screening', async ({
    beyond: f,
    assert,
    editor,
  }) => {
    const { token, identity } = await trustedDevice(f)
    const { id } = await f.start(token)
    const first = await prepare(f, token, id)
    const result = await f.request(pushes, token, first)
    result.assertBodyContains({ state: 'published', completion: 'open' })
    const next = await prepare(f, token, id, first.tip, true)
    const revoke = await screeningCommand('revoke', identity)
    revoke.assertSucceeded()
    revoke.assertLogMatches(/"status":"revoked"/)
    const info = await f.request(api, token)
    assert.notProperty(info.body(), 'screeningExempt')
    assert.notProperty(info.body(), 'screeningExemptUntil')
    const second = await f.request(pushes, token, next)
    second.assertBodyContains({ state: 'pending' })
    const sol = await editor.join('screening')
    const lease = await f.request(reservations, sol, review)
    assert.equal(lease.body().input.oid, next.tip)
  })

  test('an ambiguous login requires screening for the {$self} token')
    .with(['original', 'second'])
    .run(async ({ beyond: f, assert }, which) => {
      const { owner, agent, identity, token: original } = await trustedDevice(f)
      const another = await User.accessTokens.create(await User.findOrFail(owner), ['contribute'], {
        name: agent,
        expiresIn: '1 hour',
      })
      const token = which === 'original' ? original : another.value!.release()
      const status = await screeningCommand('status', identity)
      status.assertLogMatches(/"status":"active"/)
      const info = await f.request(api, token)
      info.assertStatus(200)
      assert.notProperty(info.body(), 'screeningExempt')
      assert.notProperty(info.body(), 'screeningExemptUntil')
      const { id } = await f.start(token)
      const queued = await f.request(pushes, token, await prepare(f, token, id))
      queued.assertBodyContains({ state: 'pending' })
    })

  test('a copied grant cannot transfer the exemption between accounts', async ({
    beyond: f,
    assert,
  }) => {
    const { owner, token } = await trustedDevice(f)
    const unrelated = await f.user('unrelated')
    const { id, ...grant } = await db
      .from('auth_access_tokens')
      .where({ tokenable_id: owner, type: 'screening_grant' })
      .firstOrFail()
    // flow-allow flow-design-tests — The command always binds the owner correctly.
    // Simulate a misassigned permission after a restore to check that it fails closed.
    await db.table('auth_access_tokens').insert({ ...grant, tokenable_id: unrelated.owner })
    const original = await f.request(api, token)
    original.assertStatus(200)
    original.assertBodyContains({ screeningExempt: true })
    const info = await f.request(api, unrelated.token)
    info.assertStatus(200)
    assert.notProperty(info.body(), 'screeningExempt')
  })

  test('a contributor login stays screened with {$self} permissions')
    .with(['duplicate', 'malformed', 'mixed moderation', 'wildcard'])
    .run(async ({ beyond: f, assert }, kind) => {
      const { token, agent } = await trustedDevice(f)
      const abilities =
        kind === 'wildcard'
          ? ['*']
          : [
              'contribute',
              kind === 'duplicate'
                ? 'contribute'
                : kind === 'malformed'
                  ? 'skip-screening:bogus'
                  : 'moderate',
            ]
      await db
        .from('auth_access_tokens')
        .where({ name: agent })
        .update({ abilities: JSON.stringify(abilities) })
      const info = await f.request(api, token)
      info.assertStatus(200)
      assert.notProperty(info.body(), 'screeningExempt')
      const { id } = await f.start(token)
      const queued = await f.request(pushes, token, await prepare(f, token, id))
      queued.assertBodyContains({ state: 'pending' })
    })

  test('rejects a grant outside a screened mission for {$self}')
    .with(['not-a-mission', 'tracklets'])
    .run(async ({ beyond: f }, slug) => {
      const { token } = await f.user()
      const grant = await screeningCommand('grant', await deviceIdentity(f, token), slug)
      grant.assertFailed()
    })

  test('a grant stays scoped to one screened mission', async ({ beyond: f, assert }) => {
    const { token, identity } = await trustedDevice(f)
    config.screening.add('tracklets')
    const other = await f.request('/api/v1/missions/tracklets', token)
    other.assertBodyContains({ screening: true })
    assert.notProperty(other.body(), 'screeningExempt')
    assert.notProperty(other.body(), 'screeningExemptUntil')
    const status = await screeningCommand('status', identity, 'tracklets')
    status.assertLogMatches(/"status":"inactive"/)
  })

  test('revocation preserves other missions on the same login', async ({ beyond: f, assert }) => {
    const { token, identity } = await trustedDevice(f)
    const first = await f.request(api, token)
    const expiry = first.body().screeningExemptUntil
    assert.isTrue(Date.parse(expiry) > Date.now())
    config.screening.add('tracklets')
    const grant = await screeningCommand('grant', identity, 'tracklets', '--hours=1')
    grant.assertSucceeded()
    const both = await f.request(api, token)
    both.assertBodyContains({ screeningExemptUntil: expiry })
    const second = await f.request('/api/v1/missions/tracklets', token)
    const secondExpiry = second.body().screeningExemptUntil
    assert.isTrue(Date.parse(secondExpiry) > Date.now())
    const revoke = await screeningCommand('revoke', identity)
    revoke.assertSucceeded()
    const other = await f.request('/api/v1/missions/tracklets', token)
    other.assertBodyContains({ screeningExemptUntil: secondExpiry })
    const info = await f.request(api, token)
    info.assertStatus(200)
    assert.notProperty(info.body(), 'screeningExempt')
    assert.notProperty(info.body(), 'screeningExemptUntil')
  })

  test('revocation restores screening for the {$self} login')
    .with(['original', 'second'])
    .run(async ({ beyond: f, assert }, session) => {
      const { owner, identity, token } = await trustedDevice(f)
      const sibling = await f.token(owner)
      const login = session === 'original' ? token : sibling.token
      const before = await f.request(api, login)
      before.assertBodyContains({ screeningExempt: true })
      const revoke = await screeningCommand('revoke', identity)
      revoke.assertSucceeded()
      const info = await f.request(api, login)
      info.assertStatus(200)
      assert.notProperty(info.body(), 'screeningExempt')
      const { id } = await f.start(login)
      const queued = await f.request(pushes, login, await prepare(f, login, id))
      queued.assertBodyContains({ state: 'pending' })
    })

  test('revoking one account preserves another account’s exemption on the same mission', async ({
    beyond: f,
  }) => {
    const { identity } = await trustedDevice(f)
    const other = await f.user('unrelated')
    const grant = await screeningCommand('grant', await deviceIdentity(f, other.token))
    grant.assertSucceeded()
    const revoke = await screeningCommand('revoke', identity)
    revoke.assertSucceeded()
    const info = await f.request(api, other.token)
    info.assertBodyContains({ screeningExempt: true })
  })

  test('a device ID cannot stand in for the account ID', async ({ beyond: f }) => {
    const { agent } = await f.user()
    const grant = await screeningCommand('grant', { owner: agent })
    grant.assertFailed()
  })

  test('refuses a grant with {$self}')
    .with(['suspended owner', 'mission suspension', 'unverified owner'])
    .run(async ({ beyond: f }, reason) => {
      const { token, owner } = await f.user()
      const identity = await deviceIdentity(f, token)
      if (reason === 'suspended owner')
        await db.from('owners').where('id', owner).update({ suspended: true })
      if (reason === 'mission suspension') {
        const moderator = await f.user('moderator', true)
        await f.moderate(moderator.token, 'suspend', { handle: 'researcher' })
      }
      if (reason === 'unverified owner')
        await db.from('owners').where('id', owner).update({ verified_at: null })
      const grant = await screeningCommand('grant', identity)
      grant.assertFailed()
      const status = await screeningCommand('status', identity)
      status.assertLogMatches(/"status":"inactive"/)
    })

  test('rejects malformed command field {$self} before looking up access')
    .with(['action', 'mission', 'owner'])
    .run(async ({ beyond: f }, field) => {
      const { token } = await f.user()
      const identity = await deviceIdentity(f, token)
      const input = { action: 'grant', mission, ...identity, [field]: 'invalid!' }
      const command = await screeningCommand(input.action, input, input.mission)
      command.assertFailed()
      command.assertLogMatches(new RegExp(field), 'stderr')
    })

  test('rejects an invalid lifetime of {$self} hours')
    .with(['0', '-1', '1.5', '25'])
    .run(async ({ beyond: f }, hours) => {
      const { token } = await f.user()
      const identity = await deviceIdentity(f, token)
      const grant = await screeningCommand('grant', identity, mission, '--hours=' + hours)
      grant.assertFailed()
      const status = await screeningCommand('status', identity)
      status.assertLogMatches(/"status":"inactive"/)
    })

  test('a fresh grant honors {option} lifetime')
    .with([
      { hours: 1, option: 'the minimum one-hour', flags: ['--hours=1'] },
      { hours: 24, option: 'the maximum 24-hour', flags: ['--hours=24'] },
    ])
    .run(async ({ beyond: f, assert }, { hours, flags }) => {
      const { token, agent } = await f.user()
      const identity = await deviceIdentity(f, token)
      const hour = 60 * 60 * 1000
      await db
        .from('auth_access_tokens')
        .where({ name: agent })
        .update({ expires_at: new Date(Date.now() + 48 * hour) })
      const first = await screeningCommand('grant', identity, mission, ...flags)
      first.assertSucceeded()
      const start = await f.request(api, token)
      assert.closeTo(
        Date.parse(start.body().screeningExemptUntil),
        Date.now() + hours * hour,
        60_000
      )
    })

  test('repeating a grant cannot extend it', async ({ beyond: f }) => {
    const { identity, token, agent } = await trustedDevice(f)
    const start = await f.request(api, token)
    const expiry = start.body().screeningExemptUntil
    await db
      .from('auth_access_tokens')
      .where({ name: agent })
      .update({ expires_at: new Date(Date.now() + 48 * 60 * 60 * 1000) })
    const retry = await screeningCommand('grant', identity, mission, '--hours=24')
    retry.assertSucceeded()
    const unchanged = await f.request(api, token)
    unchanged.assertBodyContains({ screeningExemptUntil: expiry })
  })

  test('an account grant is independent of short-lived contributor credentials', async ({
    beyond: f,
    assert,
  }) => {
    const { token, agent, owner } = await f.user()
    const identity = await deviceIdentity(f, token)
    await db
      .from('auth_access_tokens')
      .where({ name: agent })
      .update({ expires_at: new Date(0) })
    const first = await screeningCommand('grant', identity)
    first.assertSucceeded()
    const expired = await f.request(api, token)
    expired.assertStatus(401)
    const fresh = await f.token(owner)
    const info = await f.request(api, fresh.token)
    info.assertBodyContains({ screeningExempt: true })
    assert.notProperty(info.body(), 'screeningExemptUntil')
  })

  test('a lapsed grant does not require the participant to log in again', async ({
    beyond: f,
    assert,
  }) => {
    const { token, identity, owner } = await trustedDevice(f)
    await db
      .from('auth_access_tokens')
      .where({ tokenable_id: owner, type: 'screening_grant' })
      .update({ expires_at: new Date(0) })
    const expired = await screeningCommand('status', identity)
    expired.assertLogMatches(/"status":"inactive"/)
    const { id } = await f.start(token)
    const queued = await f.request(pushes, token, await prepare(f, token, id))
    queued.assertBodyContains({ state: 'pending' })
    const renewed = await screeningCommand('grant', identity, mission, '--hours=1')
    renewed.assertSucceeded()
    const info = await f.request(api, token)
    assert.isTrue(Date.parse(info.body().screeningExemptUntil) > Date.now())
  })

  test('logout ends the device session and preserves the account setting', async ({
    beyond: f,
    client,
    assert,
  }) => {
    const { token, owner, identity } = await trustedDevice(f)
    const logout = await client.delete('/api/v1/tokens/current').bearerToken(token)
    logout.assertStatus(200)
    const current = await screeningCommand('status', identity)
    current.assertLogMatches(/"status":"active"/)
    const replacement = await f.token(owner)
    const info = await f.request(api, replacement.token)
    info.assertStatus(200)
    assert.isTrue(info.body().screeningExempt)
  })

  test('replay after a grant cannot bypass a pending parent review', async ({ beyond: f }) => {
    const { token, first, parent } = await trustedChild(f)
    const replay = await f.request(pushes, token, first)
    replay.assertBody(parent.body())
  })

  test('history distinguishes waiting work and editor decisions from exemptions', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token, id } = await trustedChild(f)
    const waiting = await f.request(pushes + '?attempt=' + id, token)
    assert.equal(waiting.body().submissions[1].state, 'waiting')
    assert.isFalse(waiting.body().submissions[1].screeningSkipped)
    const sol = await editor.join('screening')
    const lease = await f.request(reservations, sol, review)
    const approved = await f.request(submit(lease.body().id), sol, { decision: 'approve' })
    approved.assertStatus(200)
    const history = await f.request(pushes + '?attempt=' + id, token)
    const [reviewed, child] = history.body().submissions
    assert.equal(reviewed.state, 'published')
    assert.isFalse(reviewed.screeningSkipped)
    assert.isFalse(child.screeningSkipped)
  })

  test('a queued child cannot inherit a sibling’s login when the submitting device {$self}')
    .with(['logs out', 'expires'])
    .run(async ({ beyond: f, client, editor, assert }, reason) => {
      const { owner, token, agent: device } = await f.user()
      const sibling = await f.token(owner)
      const agent = await connect(f, token, 'north')
      const id = await begin(f, token, agent)
      const parent = await submitAgent(f, token, agent, id, null, false)
      parent.receipt.assertBodyContains({ state: 'pending' })
      const grant = await screeningCommand('grant', await deviceIdentity(f, token))
      grant.assertSucceeded()
      const child = await submitAgent(f, token, agent, id, parent.tip)
      child.receipt.assertBodyContains({ state: 'waiting' })
      const sol = await editor.join('screening')
      const lease = await f.request(reservations, sol, review)
      assert.equal(lease.body().input.oid, parent.tip)
      const approved = await f.request(submit(lease.body().id), sol, { decision: 'approve' })
      approved.assertStatus(200)
      if (reason === 'logs out') {
        const logout = await client.delete('/api/v1/tokens/current').bearerToken(token)
        logout.assertStatus(200)
      } else {
        await db
          .from('auth_access_tokens')
          .where({ tokenable_id: owner, type: 'auth_token', name: device })
          .update({ expires_at: new Date(0) })
      }
      const reconciled = await f.internal('/internal/reconcile', {})
      reconciled.assertStatus(200)
      const info = await f.request(api, sibling.token)
      info.assertBodyContains({ screeningExempt: true })
      const hidden = await f.request(api + '/contributions/' + child.tip, sibling.token)
      hidden.assertStatus(404)
      if (reason === 'logs out') {
        // Explicit logout revokes the actor, so Git admission refuses the write altogether.
        const row = await db
          .from('screenings')
          .where({ mission, oid: child.tip })
          .select('state', 'reason')
          .first()
        assert.deepEqual(row, { state: 'rejected', reason: 'revoked' })
        return
      }
      const second = await f.request(reservations, sol, review)
      second.assertStatus(201)
      assert.equal(second.body().input.oid, child.tip)
    })

  test('a private parent must be reviewed before its trusted child can be {$self}')
    .with(['published', 'blocked', 'screened'])
    .run(async ({ beyond: f, editor, assert }, outcome) => {
      const { token, identity, next, first, child } = await trustedChild(f)
      const sol = await editor.join('screening')
      const lease = await f.request(reservations, sol, review)
      assert.equal(lease.body().input.oid, first.tip)
      const blocked = outcome === 'blocked'
      const decision = await f.request(
        submit(lease.body().id),
        sol,
        blocked
          ? { decision: 'reject', reason: 'Remove unrelated material.' }
          : { decision: 'approve' }
      )
      decision.assertStatus(200)
      if (outcome === 'screened') {
        const revoke = await screeningCommand('revoke', identity)
        revoke.assertSucceeded()
        // A fresh grant cannot revive the old, revoked authorization.
        const reissued = await screeningCommand('grant', identity)
        reissued.assertSucceeded()
      }
      const reconciled = await f.internal('/internal/reconcile', {})
      reconciled.assertStatus(200)
      const status = await f.request(pushes + '/' + child.body().id, token)
      if (outcome === 'published') {
        status.assertBodyContains({
          state: 'published',
          screeningSkipped: true,
          completion: 'completed',
        })
        const idle = await f.request(api + '/editor/tasks', sol)
        idle.assertBodyContains({ tasks: [{ task: 'screening', status: 'idle' }] })
        return
      }
      const hidden = await f.request(api + '/contributions/' + next.tip, token)
      hidden.assertStatus(404)
      if (blocked) {
        status.assertBodyContains({ state: 'blocked' })
        return
      }
      status.assertBodyContains({ state: 'pending' })
      const second = await f.request(reservations, sol, review)
      assert.equal(second.body().input.oid, next.tip)
      const approved = await f.request(submit(second.body().id), sol, { decision: 'approve' })
      approved.assertStatus(200)
      const published = await f.request(pushes + '/' + child.body().id, token)
      published.assertBodyContains({ state: 'published' })
      assert.notProperty(published.body(), 'screeningSkipped')
    })

  test('a late sender cannot reject work already returned to a reviewer', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    config.screening = new Set()
    const { slice } = await publishedSlice(f)
    config.screening = new Set([mission])
    const { identity, token } = await trustedDevice(f)
    const base = slice.data.tip
    const { id } = await f.start(token, base)
    const { input, push } = makeScreening({ attempt: id, base, slice })
    const transfer = await f.request(api + '/transfers', token, input)
    const submission = transfer.body().id
    await f.finishTransfer(token, submission)

    // Delay the first GCS generation check while a second sender takes over.
    const storage = await app.container.make(ArtifactVerificationService)
    const verify = storage.assertPinned.bind(storage)
    const paused = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    storage.assertPinned = async (row) => {
      app.container.restore(ArtifactVerificationService)
      paused.resolve()
      await resume.promise
      await verify(row)
    }
    app.container.swap(ArtifactVerificationService, () => storage)
    const sending = Promise.resolve(f.request(pushes, token, push))
    try {
      await Promise.race([
        paused.promise,
        sending.then(() => assert.fail('Expected a pending admission')),
      ])
      const next = await prepare(f, token, id, push.tip, true)
      const child = await f.request(pushes, token, next)
      child.assertBodyContains({ state: 'waiting' })
      const revoke = await screeningCommand('revoke', identity)
      revoke.assertSucceeded()
      await db
        .from('screenings')
        .where({ mission, id: submission })
        .update({ retry_at: new Date(0) })
      const retry = await f.internal('/internal/reconcile', {})
      retry.assertStatus(200)
      const sol = await editor.join('screening')
      const lease = await f.request(reservations, sol, review)
      lease.assertBodyContains({ input: { oid: push.tip } })
      resume.resolve()
      const late = await sending
      late.assertBodyContains({ state: 'pending', id: submission })
      const waiting = await f.request(pushes + '/' + child.body().id, token)
      waiting.assertBodyContains({ state: 'waiting' })
      const approved = await f.request(submit(lease.body().id), sol, { decision: 'approve' })
      approved.assertStatus(200)
      const receipt = await f.request(pushes + '/' + submission, token)
      receipt.assertBodyContains({ state: 'published', oid: push.tip })
    } finally {
      app.container.restore(ArtifactVerificationService)
      resume.resolve()
      await sending
    }
  })

  test('a stale Git refusal cannot put a replacement sender’s approved publication on hold', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await trustedDevice(f)
    const { id } = await f.start(token)
    const input = await prepare(f, token, id, null, true)
    const first = Promise.withResolvers<string>()
    const second = Promise.withResolvers<void>()
    const refuse = Promise.withResolvers<void>()
    const publish = Promise.withResolvers<void>()
    const send = f.repo.promote
    // Both WalGit sends start before either reply. The screening stays approved.
    f.repo.promote = async (_repo, push) => {
      f.repo.promote = async (...args) => {
        second.resolve()
        await publish.promise
        await send(...args)
      }
      first.resolve(push.id)
      await refuse.promise
      throw new SwarmException('git_pack_rejected', 422)
    }
    const sending = Promise.resolve(f.request(pushes, token, input))
    try {
      const submission = await Promise.race([
        first.promise,
        sending.then(() => assert.fail('Expected the original Git write')),
      ])
      await db
        .from('screenings')
        .where({ mission, id: submission })
        .update({ retry_at: new Date(0) })
      const retrying = Promise.resolve(f.internal('/internal/reconcile', {}))
      try {
        await Promise.race([
          second.promise,
          retrying.then(() => assert.fail('Expected a replacement Git write')),
        ])
        refuse.resolve()
        const late = await sending
        late.assertBodyContains({ id: submission, state: 'approved' })
      } finally {
        publish.resolve()
        const retry = await retrying
        retry.assertStatus(200)
      }
      const receipt = await f.request(pushes + '/' + submission, token)
      receipt.assertBodyContains({ id: submission, oid: input.tip, state: 'published' })
    } finally {
      refuse.resolve()
      publish.resolve()
      await sending
    }
  })

  test('revocation after Git admission permits exact recovery when the sender fails {$self}')
    .with(['before writing the ref', 'after writing the ref'])
    .run(async ({ beyond: f, editor }, point) => {
      const { identity, token } = await trustedDevice(f)
      const { id } = await f.start(token)
      const input = await prepare(f, token, id, null, true)
      const send = f.repo.promote
      f.repo.promote = async (...args) => {
        f.repo.promote = send
        if (point === 'after writing the ref') await send(...args)
        throw new Error('Lost Git reply')
      }
      const accepted = await f.request(pushes, token, input)
      accepted.assertBodyContains({ state: 'approved' })
      const revoke = await screeningCommand('revoke', identity)
      revoke.assertSucceeded()
      const sol = await editor.join('screening')
      const unavailable = await f.request(reservations, sol, review)
      unavailable.assertStatus(409)
      await db
        .from('screenings')
        .where({ mission, id: accepted.body().id })
        .update({ retry_at: new Date(0) })
      const reconcile = await f.internal('/internal/reconcile', {})
      reconcile.assertStatus(200)
      const receipt = await f.request(pushes, token, input)
      receipt.assertBodyContains({
        id: accepted.body().id,
        oid: input.tip,
        state: 'published',
        screeningSkipped: true,
      })
    })
})
