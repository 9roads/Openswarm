import { test } from '@japa/runner'
import {
  competingSources,
  makeScreening,
  pendingAfterPublication,
  prepare,
  publishedSlice,
  queue,
  submit,
} from '#tests/helpers/screening'
import { pointer } from '#tests/helpers/lfs'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import config from '#config/editor'
import BeyondPilot, { api, mission, instructions } from '#tests/helpers/beyond'
import TestEditor, { readingFor, reservations, skip } from '#tests/helpers/editor'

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
    const skipped = await f.request(submit(daily.body().id), astra, {
      ...skip,
      reading: readingFor(daily.body().id),
    })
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
      const completed = await f.request(
        submit(id),
        owner,
        task === 'journal' ? { ...skip, reading: readingFor(id) } : reject
      )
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
      api + '/contributions/' + instructions,
      path + '/research?view=changes',
    ])
    .run(async ({ beyond: f, editor }, url) => {
      const sol = await editor.join('screening')
      const read = await f.request(url, sol)
      read.assertStatus(403)
    })

  test('a screening credential cannot select sources', async ({ beyond: f, editor }) => {
    const sol = await editor.join('screening')
    const sources = await f.request(path + '/sources', sol, { oids: [instructions] })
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

  test('settlement waits for the private chain and checks the requested base after release', async ({
    beyond: f,
    editor,
  }) => {
    const { token, owner } = await f.user()
    const sibling = await f.token(owner)
    const reviewer = await editor.join('screening')
    const { id, generation } = await f.start(token)
    const attemptPath = api + '/attempts/' + id
    const check = attemptPath + '/settlement'
    const input = await prepare(f, token, id)
    const queued = await f.request(pushes, token, input)
    queued.assertStatus(202)
    const child = await prepare(f, token, id, input.tip)
    const waiting = await f.request(pushes, token, child)
    waiting.assertBodyContains({ state: 'waiting' })
    const release = await f.request(attemptPath + '/release', token, { generation })
    release.assertStatus(200)
    const pending = await f.request(check, token)
    pending.assertBody({ id, generation, settled: false })
    const lease = await f.request(reservations, reviewer, screening)
    const rejected = await f.request(submit(lease.body().id), reviewer, reject)
    rejected.assertStatus(200)
    const settled = await f.request(check, sibling.token)
    settled.assertHeader('cache-control', 'private, no-store')
    settled.assertBody({ id, generation, settled: true })
    const privateTip = await f.request(attemptPath + '/settlement?base=' + input.tip, sibling.token)
    privateTip.assertBody({ id, generation, settled: false })
    const main = await f.request(attemptPath + '/settlement?base=' + instructions, sibling.token)
    main.assertBody({ id, generation, settled: false })
  })

  test('a released attempt settles when reconciliation expires its screening', async ({
    beyond: f,
  }) => {
    const { token, owner } = await f.user()
    const { id, generation } = await f.start(token)
    const attemptPath = api + '/attempts/' + id
    const input = await prepare(f, token, id)
    const queued = await f.request(pushes, token, input)
    queued.assertStatus(202)
    const release = await f.request(attemptPath + '/release', token, { generation })
    release.assertStatus(200)
    await db
      .from('screenings')
      .where({ mission, owner, attempt: id, id: queued.body().id })
      .update({ expires_at: new Date(0) })
    const check = attemptPath + '/settlement'
    const pending = await f.request(check, token)
    pending.assertBody({ id, generation, settled: false })
    const reconciled = await f.internal('/internal/reconcile', {})
    reconciled.assertStatus(200)
    const settled = await f.request(check, token)
    settled.assertStatus(200)
    settled.assertBody({ id, generation, settled: true })
  })

  test('a held receipt outside the latest twenty submissions still blocks settlement', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const reviewer = await editor.join('screening')
    const { id, generation } = await f.start(token)
    const first = await f.request(pushes, token, await prepare(f, token, id))
    first.assertStatus(202)
    f.repo.promote = async (repo, p) => {
      f.repo.refs.set(repo + '/' + p.ref, instructions)
    }
    const review = await f.request(reservations, reviewer, screening)
    const decision = await f.request(submit(review.body().id), reviewer, approve)
    decision.assertStatus(200)
    const held = await f.request(pushes + '/' + first.body().id, token)
    held.assertBodyContains({ state: 'held' })

    // Queue a fresh chain beyond the receipt history window.
    await limiter.clear(['memory'])
    let base: string | null = null
    for (let i = 0; i < 20; i++) {
      const input = await prepare(f, token, id, base)
      const queued = await f.request(pushes, token, input)
      queued.assertStatus(202)
      base = input.tip
    }
    const lease = await f.request(reservations, reviewer, screening)
    const rejected = await f.request(submit(lease.body().id), reviewer, reject)
    rejected.assertStatus(200)
    const history = await f.request(pushes + '?attempt=' + id, token)
    assert.deepEqual(
      history.body().submissions.map((s: { state: string }) => s.state),
      ['rejected', ...Array(19).fill('blocked')]
    )
    const attemptPath = api + '/attempts/' + id
    const release = await f.request(attemptPath + '/release', token, { generation })
    release.assertStatus(200)
    const check = await f.request(attemptPath + '/settlement', token)
    check.assertBody({ id, generation, settled: false })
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
    let base: string | null = null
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

  test('a draft based on a private parent {outcome}')
    .with([
      { outcome: 'defers checks for its own parent', status: 200, valid: true },
      { outcome: 'rejects an unrelated unpublished source', status: 200, valid: false },
      { outcome: 'rejects another agent’s private base', status: 409, valid: false },
    ])
    .run(async ({ beyond: f, assert }, { status, valid }) => {
      const { token } = await f.user()
      const { id } = await f.start(token)
      const first = await prepare(f, token, id)
      const queued = await f.request(pushes, token, first)
      queued.assertStatus(202)
      const author = status === 409 ? await f.user('peer') : { token }
      const attempt = status === 409 ? await f.start(author.token) : { id }
      const citation = status === 200 && !valid ? 'b'.repeat(40) : undefined
      const { input } = makeScreening({ attempt: attempt.id, base: first.tip, citation })
      const response = await f.request(
        api + '/attempts/' + attempt.id + '/validations',
        author.token,
        input
      )
      response.assertStatus(status)
      if (status === 409) return response.assertBodyContains({ error: 'lease_lost' })
      if (!valid) {
        assert.isFalse(response.body().valid)
        assert.equal(response.body().errors[0].code, 'unknown_source')
        return
      }
      response.assertBody({
        valid: true,
        errors: [],
        deferred: ['source checks pending publication of the parent'],
      })
      const history = await f.request(pushes + '?attempt=' + id, token)
      assert.lengthOf(history.body().submissions, 1)
      assert.equal(history.body().submissions[0].id, queued.body().id)
    })

  test('a screened transfer cannot start a second root on an anchored lease', async ({
    beyond: f,
  }) => {
    const { token } = await f.user()
    config.screening = new Set()
    const published = await f.submit(token)
    config.screening = new Set([mission])
    const { id } = await f.start(token, published)
    const { input } = makeScreening({ attempt: id, base: null })
    const refused = await f.request(api + '/transfers', token, input)
    refused.assertStatus(409)
    refused.assertBodyContains({ error: 'lease_lost' })
  })

  test('a transfer cannot cite a private {source} as an ancestor')
    .with([{ source: 'descendant' }, { source: 'expired submission' }])
    .run(async ({ beyond: f }, { source }) => {
      const { token } = await f.user()
      const { id } = await f.start(token)
      const first = await prepare(f, token, id)
      const root = await f.request(pushes, token, first)
      root.assertStatus(202)
      const second = await prepare(f, token, id, first.tip)
      const child = await f.request(pushes, token, second)
      child.assertStatus(202)
      const expired = source === 'expired submission'
      if (expired)
        await db
          .from('screenings')
          .where({ mission, id: root.body().id })
          .update({ expires_at: new Date(0) })
      const [base, citation] = expired ? [second.tip, first.tip] : [first.tip, second.tip]
      const { input } = makeScreening({ attempt: id, base, citation })
      const refused = await f.request(api + '/transfers', token, input)
      refused.assertStatus(422)
      refused.assertBodyContains({ error: 'unknown_source' })
    })

  test('a transfer omitting the private source with {reference} must supply the peer slice')
    .with([
      { reference: 'no link', cite: false },
      { reference: 'a public link', cite: true },
    ])
    .run(async ({ beyond: f, assert }, { cite }) => {
      // Publish the original under a different owner before enabling review.
      config.screening = new Set()
      const { peer, slice } = await publishedSlice(f)
      const citation = cite ? await f.submit(peer.token) : undefined
      config.screening = new Set([mission])

      const { token } = await f.user()
      const { id: attempt } = await f.start(token, slice.data.tip)
      const first = makeScreening({ attempt, base: slice.data.tip, slice })
      await queue(f, token, first)
      const next = await prepare(f, token, attempt, first.push.tip)
      const middle = await f.request(pushes, token, next)
      middle.assertStatus(202)

      // The intervening text-only submission does not carry the peer's object.
      const child = { attempt, base: next.tip, slice }
      // Citing a public result also exercises the private ancestry lookup
      // without authorizing the earlier submission that carries the slice.
      const uncited = makeScreening({ ...child, citation })
      const missing = await f.request(api + '/transfers', token, uncited.input)
      missing.assertStatus(422)
      missing.assertBodyContains({ error: 'missing_local_lfs_bytes' })
      const cited = makeScreening({ ...child, citation: first.push.tip })
      const inherited = await f.request(api + '/transfers', token, cited.input)
      inherited.assertStatus(200)
      assert.deepEqual(inherited.body().missing, [])
    })

  test('an inherited slice keeps the source from {priority}')
    .with([
      { priority: 'a parent with a higher commit ID', parent: true, reverse: false },
      { priority: 'the lower cited commit ID when cited first', parent: false, reverse: false },
      { priority: 'the lower cited commit ID when cited last', parent: false, reverse: true },
    ])
    .run(async ({ beyond: f, assert }, { parent, reverse }) => {
      config.screening = new Set()
      const { peer, slice } = await publishedSlice(f)
      const { sha256: oid, bytes: size } = slice.file
      const published = await f.submit(peer.token, {
        base: slice.data.tip,
        inputs: JSON.parse(slice.data.files['inputs.json']).inputs,
        extra: { [slice.file.path]: pointer({ oid, size }) },
      })
      config.screening = new Set([mission])
      const { token } = await f.user()
      const { id: attempt } = await f.start(token, slice.data.tip)
      const { first, second } = competingSources({ attempt, slice, published })
      await queue(f, token, first)
      await queue(f, token, second)
      let base = second.push.tip
      const citations = [first.push.tip]
      if (!parent) {
        const text = makeScreening({ attempt, base })
        await queue(f, token, text)
        citations.push(second.push.tip)
        base = text.push.tip
      }
      const citation = reverse ? citations.reverse() : citations
      const next = makeScreening({ attempt, base, slice, citation })
      const transfer = await f.request(api + '/transfers', token, next.input)
      transfer.assertStatus(200)
      assert.deepEqual(transfer.body().missing, [])
      const objects = await db
        .from('transfer_objects')
        .where({ mission, transfer: transfer.body().id })
        .select('oid', 'source')
      assert.deepEqual(objects, [{ oid, source: parent ? published : slice.data.tip }])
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
    const third = await prepare(f, token, a.id, second.tip)
    const intermediate = await f.request(pushes, token, third)
    intermediate.assertStatus(202)
    // Resolving the first citation requires traversing an uncited intermediate step.
    const fourth = await prepare(f, token, a.id, third.tip, true, first.tip)
    const end = await f.request(pushes, token, fourth)
    end.assertBodyContains({ state: 'waiting' })
    const lease = await f.request(reservations, reviewer, screening)
    const decision = await f.request(submit(lease.body().id), reviewer, reject)
    decision.assertStatus(200)
    const status = await f.request(pushes + '/' + end.body().id, token)
    status.assertBodyContains({ state: 'blocked' })
    const reopened = await f.request(pushes + '?attempt=' + a.id, token)
    reopened.assertBodyContains({ outcome: 'active' })
    const fixed = await prepare(f, token, a.id, null, true)
    const accepted = await f.request(pushes, token, fixed)
    accepted.assertStatus(202)
  })

  test('a final submission settles if its {$self} is restricted after admission')
    .with(['parent', 'citation'])
    .run(async ({ beyond: f, editor }, source) => {
      const peer = await f.user('peer')
      const moderator = await f.user('moderator', true)
      const { token } = await f.user()
      const reviewer = await editor.join('screening')
      config.screening = new Set()
      const oid = await f.submit(peer.token)
      config.screening = new Set([mission])
      const base = source === 'parent' ? oid : null
      const { id, generation } = await f.start(token, base)
      const input = await prepare(f, token, id, base, true, source === 'citation' ? oid : undefined)
      const queued = await f.request(pushes, token, input)
      queued.assertStatus(202)
      f.repo.promote = async (repo, push) => {
        await f.moderate(moderator.token, 'restrict', { oid })
        f.repo.refs.set(repo + '/' + push.ref, push.oid)
      }
      const review = await f.request(reservations, reviewer, screening)
      const decision = await f.request(submit(review.body().id), reviewer, approve)
      decision.assertStatus(200)
      const receipt = await f.request(pushes + '/' + queued.body().id, token)
      receipt.assertBodyContains({ state: 'published', visible: false, completion: 'restricted' })
      const history = await f.request(pushes + '?attempt=' + id, token)
      history.assertBodyContains({ outcome: 'released' })
      const settlement = await f.request(api + '/attempts/' + id + '/settlement', token)
      settlement.assertBody({ id, generation, settled: true })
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
      f.repo.refs.set(repo + '/' + p.ref, instructions)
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
    for (let i = 0; i < 11; i++) {
      const attempt = await f.start(token)
      const push = await prepare(f, token, attempt.id, null, true)
      const result = await f.request(pushes, token, push)
      result.assertStatus(202)
    }
    const active = await f.request(api + '/attempts', token)
    active.assertBodyContains({ items: [] })
  })

  test('a rejected final submission is {outcome} with {live} live investigations in {scope}')
    .with([
      { live: 9, outcome: 'active', scope: mission },
      { live: 10, outcome: 'released', scope: mission },
      { live: 10, outcome: 'released', scope: 'tracklets' },
    ])
    .run(async ({ beyond: f, editor }, { live, outcome, scope }) => {
      const { token, owner } = await f.user()
      const reviewer = await editor.join('screening')
      const { id } = await f.start(token)
      const result = await f.request(pushes, token, await prepare(f, token, id, null, true))
      result.assertStatus(202)
      const other = await f.token(owner)
      await Promise.all(
        Array.from({ length: live }, () =>
          scope === mission ? f.start(other.token) : f.attempt(other.token, null, scope)
        )
      )
      const lease = await f.request(reservations, reviewer, screening)
      const decision = await f.request(submit(lease.body().id), reviewer, reject)
      decision.assertStatus(200)
      const current = await f.request(pushes + '?attempt=' + id, token)
      current.assertBodyContains({ outcome })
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

  test('a lost screening reply can be recovered after the work lease expires', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { id } = await f.start(token)
    const input = await prepare(f, token, id)
    const queued = await f.request(pushes, token, input)
    queued.assertStatus(202)
    await db
      .from('attempts')
      .where({ mission, id })
      .update({ expires_at: new Date(0) })
    const replay = await f.request(pushes, token, input)
    replay.assertStatus(202)
    replay.assertBodyContains({ id: queued.body().id, state: 'pending', oid: input.tip })
    assert.notProperty(replay.body(), 'ticket')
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
    const settlement = api + '/attempts/' + a.id + '/settlement'
    const unresolved = await f.request(settlement, token)
    unresolved.assertBody({ id: a.id, generation: a.generation, settled: false })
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
    const settled = await f.request(settlement + '?base=' + second.tip, token)
    settled.assertBody({ id: a.id, generation: a.generation, settled: true })
  })
})
