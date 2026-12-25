import { test } from '@japa/runner'
import { pendingAfterPublication, prepare, submit } from '#tests/helpers/screening'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import config from '#config/editor'
import BeyondPilot, { api, mission, seed } from '#tests/helpers/beyond'
import TestEditor, { reservations, skip } from '#tests/helpers/editor'

const pushes = api + '/pushes'
const screening = { task: 'screening' }
const approve = { decision: 'approve' }
const reject = { decision: 'reject', reason: 'Unrelated advertising in the submitted text.' }
test.group('Private investigation screening', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })
  group.each.setup(({ context }) => {
    context.editor = new TestEditor(context.beyond)
    const cleanup = context.editor.setup()
    config.screening = new Set([mission])
    return cleanup
  })

  test('editorial work can proceed while an unclaimed submission waits for screening', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { sol, astra, tip } = await pendingAfterPublication(f, editor)
    const list = await f.request(api + '/editor/tasks', astra)
    assert.sameDeepMembers(list.body().tasks, [
      { task: 'journal', status: 'available' },
      { task: 'highlights', status: 'available' },
    ])
    const daily = await f.request(reservations, astra, { task: 'journal' })
    daily.assertStatus(201)
    const board = await f.request(reservations, astra, { task: 'highlights' })
    board.assertStatus(201)
    const review = await f.request(reservations, sol, screening)
    review.assertStatus(201)
    assert.equal(review.body().input.oid, tip)
  })

  test('skipping the journal leaves the screening reservation usable', async ({
    beyond: f,
    editor,
  }) => {
    const { sol, astra } = await pendingAfterPublication(f, editor)
    const daily = await f.request(reservations, astra, { task: 'journal' })
    daily.assertStatus(201)
    const review = await f.request(reservations, sol, screening)
    review.assertStatus(201)
    const skipped = await f.request(submit(daily.body().id), astra, skip)
    skipped.assertStatus(200)
    const decided = await f.request(submit(review.body().id), sol, reject)
    decided.assertStatus(200)
  })

  test('the other role cannot {operation} a {task} reservation')
    .with([
      { task: 'journal', operation: 'submit' },
      { task: 'journal', operation: 'release' },
      { task: 'screening', operation: 'submit' },
      { task: 'screening', operation: 'release' },
    ] as const)
    .run(async ({ beyond: f, editor, client }, { task, operation }) => {
      const { sol, astra } = await pendingAfterPublication(f, editor)
      const [owner, other] = task === 'journal' ? [astra, sol] : [sol, astra]
      const lease = await f.request(reservations, owner, { task })
      lease.assertStatus(201)
      const { id } = lease.body()
      const denied =
        operation === 'release'
          ? await client.delete(reservations + '/' + id).bearerToken(other)
          : await f.request(submit(id), other, task === 'journal' ? approve : skip)
      denied.assertStatus(409)
      const completed = await f.request(submit(id), owner, task === 'journal' ? skip : reject)
      completed.assertStatus(200)
    })

  test('an editorial credential cannot reserve screening', async ({ beyond: f, editor }) => {
    const astra = await editor.join()
    const denied = await f.request(reservations, astra, screening)
    denied.assertStatus(403)
  })

  test('a screening credential cannot reserve {$self}')
    .with(['journal', 'highlights'])
    .run(async ({ beyond: f, editor }, task) => {
      const sol = await editor.join('screening')
      const response = await f.request(reservations, sol, { task })
      response.assertStatus(403)
    })

  const path = reservations + '/00000000-0000-4000-8000-000000000001'
  test('a screening credential cannot read {$self}')
    .with([
      api + '/explore',
      api + '/search?q=night',
      api + '/contributions/' + seed,
      path + '/research?view=changes',
    ])
    .run(async ({ beyond: f, editor }, url) => {
      const sol = await editor.join('screening')
      const read = await f.request(url, sol)
      read.assertStatus(403)
    })

  test('a screening credential cannot select sources', async ({ beyond: f, editor }) => {
    const sol = await editor.join('screening')
    const sources = await f.request(path + '/sources', sol, { oids: [seed] })
    sources.assertStatus(403)
  })

  test('only the exact submitted files can be queued and read by the assigned editor', async ({
    assert,
    beyond: f,
    editor,
  }) => {
    const author = await f.user()
    const { token } = author
    const peer = await f.user('peer')
    const sibling = await f.token(author.owner)
    const reviewer = await editor.join('screening')
    const other = await editor.join('screening')
    const a = await f.start(token)
    const input = await prepare(f, token, a.id)
    const missing = await f.request(pushes, token, { ...input, snapshot: undefined })
    missing.assertStatus(422)
    const altered = await f.request(pushes, token, {
      ...input,
      snapshot: { ...input.snapshot, commit: input.snapshot.commit + 'changed' },
    })
    altered.assertStatus(422)
    const malformed = await f.request(pushes, token, {
      ...input,
      snapshot: {
        ...input.snapshot,
        commit: input.snapshot.commit.replace(/author .+/, 'author invalid'),
      },
    })
    malformed.assertBodyContains({ error: 'invalid_snapshot' })
    const queued = await f.request(pushes, token, input)
    queued.assertStatus(202)
    const { id } = queued.body()
    assert.notProperty(queued.body(), 'ticket')
    const replay = await f.request(pushes, token, input)
    replay.assertBodyContains({ id, state: 'pending' })
    const hidden = await f.request(pushes + '/' + id, peer.token)
    hidden.assertStatus(404)
    const privateStatus = await f.request(pushes + '/' + id, sibling.token)
    privateStatus.assertStatus(404)
    const privateHistory = await f.request(pushes + '?attempt=' + a.id, sibling.token)
    privateHistory.assertBodyContains({ submissions: [] })
    const privateReport = await f.request(api + '/contributions/' + input.tip, token)
    privateReport.assertStatus(404)
    const unauthorized = await f.request(reservations, token, screening)
    unauthorized.assertStatus(403)
    const tasks = await f.request(api + '/editor/tasks', reviewer)
    assert.deepEqual(tasks.body().tasks, [{ ...screening, status: 'available' }])
    const claims = await Promise.all(
      [reviewer, other].map((t) => f.request(reservations, t, screening))
    )
    assert.deepEqual(claims.map((r) => r.status()).sort(), [201, 409])
    const winner = claims[0].status() === 201 ? reviewer : other
    const lease = claims.find((r) => r.status() === 201)!.body()
    assert.deepEqual(lease.input.files, input.snapshot.files)
    const impostor = await f.request(
      submit(lease.id),
      winner === reviewer ? other : reviewer,
      approve
    )
    impostor.assertStatus(409)
    const incomplete = await f.request(submit(lease.id), winner, { decision: 'reject' })
    incomplete.assertStatus(422)
    const decision = await f.request(submit(lease.id), winner, reject)
    decision.assertStatus(200)
    const stale = await f.request(submit(lease.id), winner, approve)
    stale.assertStatus(409)
    const response = await f.request(pushes + '/' + id, token)
    response.assertBodyContains({
      state: 'rejected',
      reason: reject.reason,
    })
    const unpublished = await f.request(api + '/contributions/' + input.tip, peer.token)
    unpublished.assertStatus(404)
  })

  test('twenty across attempts, then rejection frees slots and blocks descendants', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token, owner } = await f.user()
    const reviewer = await editor.join('screening')
    const a = await f.start(token)
    const b = await f.start(token)
    let base = seed
    for (let i = 0; i < 19; i++) {
      const data = await prepare(f, token, a.id, base)
      const queued = await f.request(pushes, token, data)
      queued.assertStatus(202)
      queued.assertBodyContains({ state: i ? 'waiting' : 'pending' })
      base = data.tip
    }
    // Isolate queue capacity from the per-minute transfer and push limits.
    await limiter.clear(['memory'])
    const last = await prepare(f, token, b.id)
    const rival = await prepare(f, token, b.id)
    const extra = await prepare(f, token, a.id, base)
    const race = await Promise.all([last, rival].map((input) => f.request(pushes, token, input)))
    assert.deepEqual(race.map((r) => r.status()).sort(), [202, 429])
    race.find((r) => r.status() === 429)!.assertBodyContains({ error: 'pending_limit' })
    const sibling = await f.token(owner)
    const independent = await f.start(sibling.token)
    const input = await prepare(f, sibling.token, independent.id)
    const queued = await f.request(pushes, sibling.token, input)
    queued.assertStatus(202)
    const lease = await f.request(reservations, reviewer, screening)
    const queuedRejection = await f.request(submit(lease.body().id), reviewer, reject)
    queuedRejection.assertStatus(200)
    const history = await f.request(pushes + '?attempt=' + a.id, token)
    assert.deepEqual(
      history.body().submissions.map((s: { state: string }) => s.state),
      ['rejected', ...Array(18).fill('blocked')]
    )
    const invalid = await f.request(pushes, token, extra)
    invalid.assertStatus(422)
    const correction = await prepare(f, token, a.id)
    const corrected = await f.request(pushes, token, correction)
    corrected.assertStatus(202)
  })

  test('an editor can reject a private ancestor and the author can correct a closed chain', async ({
    beyond: f,
    editor,
  }) => {
    const { token } = await f.user()
    const reviewer = await editor.join('screening')
    const a = await f.start(token)
    const first = await prepare(f, token, a.id)
    const root = await f.request(pushes, token, first)
    root.assertStatus(202)
    const second = await prepare(f, token, a.id, first.tip)
    const middle = await f.request(pushes, token, second)
    middle.assertStatus(202)
    const third = await prepare(f, token, a.id, second.tip, true, first.tip)
    const end = await f.request(pushes, token, third)
    end.assertBodyContains({ state: 'waiting' })
    const lease = await f.request(reservations, reviewer, screening)
    const decision = await f.request(submit(lease.body().id), reviewer, reject)
    decision.assertStatus(200)
    const status = await f.request(pushes + '/' + end.body().id, token)
    status.assertBodyContains({ state: 'blocked' })
    const reopened = await f.request(pushes + '?attempt=' + a.id, token)
    reopened.assertBodyContains({ outcome: 'active' })
    const fixed = await prepare(f, token, a.id, seed, true)
    const accepted = await f.request(pushes, token, fixed)
    accepted.assertStatus(202)
  })

  test('a ref conflict holds the parent and blocks its descendants', async ({
    beyond: f,
    editor,
  }) => {
    const { token } = await f.user()
    const reviewer = await editor.join('screening')
    const a = await f.start(token)
    const first = await prepare(f, token, a.id)
    const root = await f.request(pushes, token, first)
    const second = await prepare(f, token, a.id, first.tip, true)
    const child = await f.request(pushes, token, second)
    f.repo.promote = async (repo, p) => {
      f.repo.refs.set(repo + '/' + p.ref, seed)
    }
    const lease = await f.request(reservations, reviewer, screening)
    const decision = await f.request(submit(lease.body().id), reviewer, approve)
    decision.assertStatus(200)
    const held = await f.request(pushes + '/' + root.body().id, token)
    held.assertBodyContains({ state: 'held' })
    const blocked = await f.request(pushes + '/' + child.body().id, token)
    blocked.assertBodyContains({ state: 'blocked' })
  })

  test('waiting for review frees the active work slot for the next investigation', async ({
    beyond: f,
  }) => {
    const { token } = await f.user()
    for (let i = 0; i < 6; i++) {
      const attempt = await f.start(token)
      const push = await prepare(f, token, attempt.id, seed, true)
      const result = await f.request(pushes, token, push)
      result.assertStatus(202)
    }
    const active = await f.request(api + '/attempts', token)
    active.assertBodyContains({ items: [] })
  })

  test('stale reviews lose access and expired requests never become public', async ({
    client,
    beyond: f,
    editor,
  }) => {
    const { token } = await f.user()
    const reviewer = await editor.join('screening')
    const a = await f.start(token)
    const data = await prepare(f, token, a.id)
    const queued = await f.request(pushes, token, data)
    const id = queued.body().id
    const first = await f.request(reservations, reviewer, screening)
    await db
      .from('screenings')
      .where({ mission, id })
      .update({ lease_until: new Date(0) })
    const late = await f.request(submit(first.body().id), reviewer, approve)
    late.assertStatus(409)
    const second = await f.request(reservations, reviewer, screening)
    const released = await client
      .delete(reservations + '/' + second.body().id)
      .bearerToken(reviewer)
    released.assertStatus(204)
    await db
      .from('screenings')
      .where({ mission, id })
      .update({ expires_at: new Date(0) })
    const reconciled = await f.internal('/internal/reconcile', {})
    reconciled.assertStatus(200)
    const expired = await f.request(pushes + '/' + id, token)
    expired.assertBodyContains({ state: 'expired' })
    const unavailable = await f.request(api + '/contributions/' + data.tip, token)
    unavailable.assertStatus(404)
  })

  test('a disconnected researcher can lose the work lease and a failed send retries without an editor', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const reviewer = await editor.join('screening')
    const a = await f.start(token)
    const first = await prepare(f, token, a.id)
    const queued = await f.request(pushes, token, first)
    const id = queued.body().id
    const second = await prepare(f, token, a.id, first.tip, true)
    const waiting = await f.request(pushes, token, second)
    waiting.assertBodyContains({ state: 'waiting' })
    await db
      .from('attempts')
      .where({ mission, id: a.id })
      .update({ expires_at: new Date(0) })
    const lease = await f.request(reservations, reviewer, screening)
    let outage = true
    f.repo.promote = async (repo, p) => {
      if (outage) throw new Error('Unavailable')
      f.repo.refs.set(repo + '/' + p.ref, p.oid)
    }
    const accepted = await f.request(submit(lease.body().id), reviewer, approve)
    accepted.assertStatus(200)
    const pending = await f.request(pushes + '/' + id, token)
    pending.assertBodyContains({ state: 'approved' })
    const locked = await f.request(reservations, reviewer, screening)
    locked.assertStatus(409)
    outage = false
    await db
      .from('screenings')
      .where({ mission, id })
      .update({ retry_at: new Date(0) })
    const retried = await f.internal('/internal/reconcile', {})
    retried.assertStatus(200)
    const receipt = await f.request(pushes + '/' + id, token)
    receipt.assertBodyContains({
      state: 'published',
      completion: 'lease_lost',
    })
    const next = await f.request(reservations, reviewer, screening)
    assert.equal(next.body().input.oid, second.tip)
    const published = await f.request(submit(next.body().id), reviewer, approve)
    published.assertStatus(200)
    const visible = await f.request(api + '/contributions/' + second.tip, token)
    visible.assertStatus(200)
  })
})
