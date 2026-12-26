import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { test } from '@japa/runner'
import ParticipantFixture from '#tests/helpers/participant_fixture'
import { StoredClient } from '#tests/helpers/credentials'
import { Client, RequestError } from '../../cli/client.js'
import { GuestRejected, OutcomeUnknown } from '../../cli/guest.js'
import { LockBusy } from '../../cli/workspace.js'

const execute = ['exec', '--', 'git', 'status']
const run = ['run', 'research/sample.py']
const publicationPaths = [
  { path: 'direct', screening: false },
  { path: 'screened', screening: true },
]

test.group('Participant permissions', () => {
  test('select returns the agent attached to the stored login', async ({ assert, cleanup }) => {
    const client = new StoredClient(cleanup)
    const north = { profile: 'north', agent: randomUUID() }
    const identity = client.connected([north])
    assert.deepEqual(await client.select('north'), { ...identity, ...north })
  })

  test('a connection response cannot change the stored {$self}')
    .with(['owner', 'device'])
    .run(async ({ assert, cleanup }, field) => {
      const client = new StoredClient(cleanup)
      client.connected([{ profile: 'north', agent: randomUUID() }], field)
      await assert.rejects(() => client.select('north'), /Credential identity changed/)
    })

  test('select rejects {why} without falling back to the device')
    .with([
      {
        why: 'a different profile',
        agents: [{ profile: 'south', agent: randomUUID() }],
        error: /Unexpected agent connection/,
      },
      { why: 'an unknown profile', agents: [], error: /Connect this agent/ },
    ])
    .run(async ({ assert, cleanup }, { agents, error }) => {
      const client = new StoredClient(cleanup)
      client.connected(agents)
      await assert.rejects(() => client.select('north'), error)
    })

  test('the CLI rejects {why} in the list of connections')
    .with([
      { why: 'a null connection', rows: () => [null] },
      { why: 'a missing name', rows: () => [{ agent: randomUUID() }] },
      { why: 'a non-string ID', rows: () => [{ profile: 'north', agent: [randomUUID()] }] },
      { why: 'the device ID', rows: (id: string) => [{ profile: 'north', agent: id }] },
      {
        why: 'duplicate IDs',
        rows: () => {
          const agent = randomUUID()
          return [
            { profile: 'north', agent },
            { profile: 'south', agent },
          ]
        },
      },
      {
        why: 'duplicate names',
        rows: () => [
          { profile: 'north', agent: randomUUID() },
          { profile: 'north', agent: randomUUID() },
        ],
      },
    ])
    .run(async ({ assert, cleanup }, { rows }) => {
      const client = new StoredClient(cleanup)
      client.connected(rows(client.saved.agent))
      await assert.rejects(() => client.agents(), /Invalid agent connections/)
    })

  test('a new device grant must supply an opaque {$self} identifier')
    .with(['owner', 'agent'])
    .run(async ({ assert }, field) => {
      const client = new Client()
      const identity = { owner: randomUUID(), agent: randomUUID(), [field]: '../account' }
      client.request = async <T>() => identity as T
      await assert.rejects(() => client.identity(true), /Invalid participant identity/)
    })

  test('a stored grant cannot silently switch to a different {$self}')
    .with(['owner', 'agent'])
    .run(async ({ assert, cleanup }, field) => {
      const client = new StoredClient(cleanup)
      const { saved } = client
      const identity = { owner: saved.owner, agent: saved.agent }
      client.request = async <T>() => identity as T
      assert.deepEqual(await client.identity(), identity)
      Object.assign(identity, { [field]: randomUUID() })
      await assert.rejects(() => client.identity(), /Credential identity changed/)
    })

  test('{command} refuses a {change} before waking a saved workspace')
    .with([
      { command: 'exec', change: 'different agent' },
      { command: 'exec', change: 'different workspace' },
      { command: 'exec', change: 'stale generation' },
      { command: 'exec', change: 'closed lease' },
      { command: 'exec', change: 'different base' },
      { command: 'resume', change: 'different agent' },
      { command: 'resume', change: 'different workspace' },
      { command: 'resume', change: 'stale generation' },
    ])
    .run(async ({ assert, cleanup }, { command, change }) => {
      const f = new ParticipantFixture(cleanup)
      const id = f.lease.id
      if (change === 'different agent') f.save({ agent: randomUUID() })
      if (change === 'different workspace') f.save({ workspace: 'b'.repeat(64) })
      if (change === 'stale generation') f.lease.generation++
      if (change === 'closed lease') f.lease.outcome = 'released'
      if (change === 'different base') f.lease.base = 'c'.repeat(40)
      const args = command === 'resume' ? ['resume', id] : ['--attempt', id, ...execute]
      await assert.rejects(
        () => f.dispatch(...args),
        /another device|registration changed|lease changed/
      )
      assert.equal(f.power, 'stopped')
    })

  test('{action} needs permission for {capability} before starting a VM')
    .with([
      { action: 'vm start', args: ['vm', 'start'], capability: 'workspace' },
      { action: 'exec', args: execute, capability: 'workspace' },
      { action: 'exec', args: execute, capability: 'exec' },
      { action: 'run', args: run, capability: 'run' },
      { action: 'run', args: run, capability: 'filePolicy' },
    ] as const)
    .run(async ({ assert, cleanup }, { args, capability }) => {
      const f = new ParticipantFixture(cleanup)
      if (capability === 'filePolicy') delete f.mission.filePolicy
      else f.mission.guest[capability] = false
      await assert.rejects(() => f.dispatch(...args), /Guest operation unavailable/)
      assert.equal(f.power, 'stopped')
    })

  test('execution fails if {change} while the VM wakes')
    .with([
      { change: 'the mission pauses', error: /Guest operation unavailable/ },
      { change: 'the lease changes', error: /lease changed/ },
      { change: 'the repository URL changes', error: /workspace changed/ },
    ])
    .run(async ({ assert, cleanup }, { change, error }) => {
      const f = new ParticipantFixture(cleanup)
      f.onWake = () => {
        if (change === 'the mission pauses') f.mission.guest.exec = false
        if (change === 'the lease changes') f.lease.generation++
        if (change === 'the repository URL changes') f.mission.url += '/different.git'
      }
      await assert.rejects(() => f.dispatch(...execute), error)
      assert.isUndefined(f.project.operation)
    })

  test('a new instructions commit leaves the current investigation usable', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    f.onWake = () => {
      f.mission.instructions = 'b'.repeat(40)
    }
    f.execute = async () => 0
    await f.dispatch(...execute)
    assert.equal(f.state.base, f.lease.base)
    assert.equal(f.power, 'running')
  })

  test('{command} refuses to modify a review checkout if the mission pauses during wake')
    .with([{ command: 'fetch' }, { command: 'lfs pull' }])
    .run(async ({ assert, cleanup }, { command }) => {
      const f = new ParticipantFixture(cleanup)
      const oid = 'e'.repeat(40)
      f.get('/contributions/' + oid, () => ({ oid }))
      f.onWake = () => {
        f.mission.guest = { workspace: false, exec: false, run: false }
      }
      const args =
        command === 'fetch' ? ['fetch', oid] : ['--source', oid, 'lfs', 'pull', 'data/a.fits']
      await assert.rejects(() => f.dispatch(...args), /Guest operation unavailable/)
      assert.equal(f.power, 'running')
    })
})

test.group('Participant host operations', () => {
  test('two agents can run concurrently without overwriting each other’s recovery record', async ({
    assert,
    cleanup,
  }) => {
    const owner = new ParticipantFixture(cleanup)
    const north = owner.sibling('north')
    const south = owner.sibling('south')
    north.execute = async () => {
      const current = north.project.operation
      assert.equal(current?.target, north.lease.id)
      const lost = await south.loseExecutionResult(assert)
      assert.equal(lost.target, south.lease.id)
      assert.deepEqual(north.project.operation, current)
      return 0
    }
    assert.equal(await north.dispatch(...run), 0)
    assert.isUndefined(north.project.operation)
    assert.equal(south.project.operation?.target, south.lease.id)
    assert.isUndefined(owner.project.operation)
  })

  test('two agents prepare uploads together and send one {path} push at a time')
    .with(publicationPaths)
    .run(async ({ assert, cleanup }, { screening }) => {
      const owner = new ParticipantFixture(cleanup, screening)
      const agents = [owner.sibling('north'), owner.sibling('south')]
      const ready = Promise.withResolvers<void>()
      const sent: string[] = []
      let prepared = 0
      let sending = 0
      let peak = 0
      const pushes = agents.map(async (agent, index) => {
        const { args } = await agent.freshDecision()
        await agent.dispatch(...args)
        const reservation = agent.commitSlice(128 + index)
        const id = randomUUID()
        const receipt = { id, oid: reservation.tip, state: 'published', completion: 'completed' }
        agent.post('/transfers', reservation, async () => {
          if (++prepared === agents.length) ready.resolve()
          await ready.promise
          return { id, state: 'ready', missing: [] }
        })
        const send = async () => {
          sent.push(reservation.tip)
          peak = Math.max(peak, ++sending)
          await setImmediate()
          sending--
        }
        if (!screening) agent.losePushReply(reservation.tip, send)
        const request = agent.api.request
        agent.api.request = async <T>(...params: Parameters<typeof request>) => {
          if (params[0] !== '/missions/' + agent.mission.slug + '/pushes' || !params[1])
            return request<T>(...params)
          if (!screening)
            return {
              id,
              oid: reservation.tip,
              state: 'requested',
              ref: 'refs/swarm/c/' + reservation.tip,
              ticket: randomUUID(),
            } as T
          await send()
          return receipt as T
        }
        agent.post('/pushes/' + id + '/confirm', {}, () => receipt)
        return agent.dispatch('push', '--complete', '--key', reservation.key)
      })
      const receipts = await Promise.all(pushes)
      assert.equal(peak, 1)
      assert.deepEqual(
        agents.map((agent) => agent.state.last),
        receipts
      )
      const tips = agents.map((agent) => agent.state.base)
      assert.notEqual(tips[0], tips[1])
      assert.sameMembers(sent, tips)
    })

  test('a named agent cannot use a decision from the {source} session')
    .with([{ source: 'unnamed' }, { source: 'north' }])
    .run(async ({ assert, cleanup }, { source }) => {
      const owner = new ParticipantFixture(cleanup)
      const sender = source === 'unnamed' ? owner : owner.sibling(source)
      const south = owner.sibling('south')
      const { args } = await sender.freshDecision()
      await assert.rejects(() => south.dispatch(...args), /Run openswarm decide first/)
    })

  test('start fresh opens a parentless draft and advances its base on publication', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const { args, draft } = await f.freshDecision()
    await f.dispatch(...args)
    assert.isNull(f.state.base)
    assert.isNull(draft.oid)
    assert.sameMembers(Object.keys(draft.files), ['.gitattributes', 'swarm.json'])
    assert.deepEqual(JSON.parse(draft.files['swarm.json']).links, [])

    const reservation = f.commitSlice(128)
    const { attempt, generation, key, tip } = reservation
    const id = randomUUID()
    const receipt = { id, oid: tip, state: 'published', completion: 'open' }
    f.post('/transfers', reservation, () => ({ id: randomUUID(), state: 'ready', missing: [] }))
    f.post('/pushes', { attempt, base: null, generation, key, tip, complete: false }, () => receipt)
    f.post('/pushes/' + id + '/confirm', {}, () => {
      f.lease.base = tip
      return receipt
    })
    assert.deepEqual(await f.dispatch('push', '--key', key), receipt)
    assert.equal(f.state.base, tip)
  })

  test('start fresh rejects verification before waking the VM', async ({ assert, cleanup }) => {
    const f = new ParticipantFixture(cleanup)
    const { args } = await f.freshDecision()
    await assert.rejects(() => f.dispatch(...args, '--activity', 'verify'), /Verification needs/)
    assert.equal(f.power, 'stopped')
  })

  test('status shows a private handoff without waking a paused mission', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    f.mission.guest = { workspace: false, exec: false, run: false }
    f.resumeError = new RequestError(403, 'restricted')
    const handoff = 'Check the second image before comparing the two reductions.'
    await f.dispatch('handoff', handoff)
    assert.deepInclude(await f.dispatch('status'), { handoff })
    assert.equal(f.power, 'stopped')
  })

  test('status recovers a lost grant and reconciles the exact commit without executing Git', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const { id: attempt, base, generation } = f.lease
    const intent = {
      key: randomUUID(),
      attempt,
      base,
      generation,
      tip: 'd'.repeat(40),
      complete: true,
    }
    f.save({ pending: { ...intent, requesting: true } })
    f.mission.guest.workspace = false
    const id = randomUUID()
    const receipt = { id, oid: intent.tip, state: 'published', completion: 'lease_lost' }
    f.post('/pushes', intent, () => ({
      id,
      oid: intent.tip,
      state: 'admitted',
      error: 'lease_lost',
    }))
    f.post('/pushes/' + id + '/confirm', {}, () => receipt)
    assert.deepEqual(await f.dispatch('status'), receipt)
    assert.deepInclude(f.state, { base: intent.tip, last: receipt, outcome: 'lease_lost' })
    assert.isUndefined(f.state.pending)
    assert.equal(f.power, 'stopped')
  })

  test('a receipt with a different {$self} cannot clear the pending publication')
    .with(['id', 'oid'])
    .run(async ({ assert, cleanup }, field) => {
      const f = new ParticipantFixture(cleanup)
      const { id: attempt, base, generation } = f.lease
      const pending = {
        id: randomUUID(),
        key: randomUUID(),
        attempt,
        base,
        generation,
        tip: 'b'.repeat(40),
        complete: false,
      }
      f.save({ pending })
      f.post('/pushes/' + pending.id + '/confirm', {}, () => ({
        id: pending.id,
        oid: pending.tip,
        state: 'published',
        [field]: field === 'id' ? randomUUID() : 'c'.repeat(40),
      }))
      await assert.rejects(() => f.dispatch('status'), /Publication identity changed/)
      assert.deepEqual(f.state.pending, pending)
      assert.equal(f.power, 'stopped')
    })

  test('a confirmed admission refusal lets the researcher correct the same draft', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const id = randomUUID()
    const { tip: oid } = f.journal({ id, refusal: 'invalid_test' })
    f.post('/pushes/' + id + '/confirm', {}, () => ({
      id,
      oid,
      state: 'requested',
      retry: 'push_same_tip',
    }))
    assert.deepInclude(await f.dispatch('status'), {
      id,
      oid,
      error: 'invalid_test',
      retry: 'correct_draft',
    })
    assert.isUndefined(f.state.pending)
    assert.equal(f.state.base, f.lease.base)
    f.execute = async () => 0
    assert.equal(await f.dispatch(...execute), 0)
  })

  test('a {reason} keeps the original publication locked')
    .with([
      { reason: 'transport loss', state: 'requested', retry: 'push_same_tip', refusal: undefined },
      {
        reason: 'pending confirmation',
        state: 'requested',
        retry: 'confirm',
        refusal: 'invalid_test',
      },
      {
        reason: 'prior admission',
        state: 'admitted',
        retry: 'push_same_tip',
        refusal: 'invalid_test',
      },
    ])
    .run(async ({ assert, cleanup }, { state, retry, refusal }) => {
      const f = new ParticipantFixture(cleanup)
      const id = randomUUID()
      const { tip: oid } = f.journal({ id, refusal })
      f.post('/pushes/' + id + '/confirm', {}, () => ({ id, oid, state, retry }))
      const { id: attempt, generation } = f.lease
      f.get('/attempts/' + attempt + '/settlement', () => ({
        id: attempt,
        generation,
        settled: false,
      }))
      assert.deepInclude(await f.dispatch('status'), { id, oid, state, retry })
      await assert.rejects(() => f.dispatch(...execute), /publication pending/)
      assert.equal(f.power, 'stopped')
    })

  test('a failed local LFS probe before reservation keeps the private commit editable', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const { key } = f.commitSlice(128)
    f.probeError = new GuestRejected('Unreadable local cache')
    await assert.rejects(() => f.dispatch('push', '--key', key), /Unreadable local cache/)
    assert.isUndefined(f.state.pending)
    f.execute = async () => 0
    assert.equal(await f.dispatch(...execute), 0)
  })

  test('a {code} refusal on {command} unlocks the original draft')
    .with([
      { command: 'push', code: 'slice_limit', status: 413 },
      { command: 'status', code: 'slice_limit', status: 413 },
      { command: 'status', code: 'record_limit', status: 413 },
      { command: 'push', code: 'artifact_quota', status: 429 },
      { command: 'status', code: 'artifact_quota', status: 429 },
    ])
    .run(async ({ assert, cleanup }, { command, code, status }) => {
      const f = new ParticipantFixture(cleanup)
      const reservation = f.commitSlice(8 * 1024 ** 2 + 1)
      const push = ['push', '--key', reservation.key]
      if (command === 'status') {
        f.post('/transfers', reservation, () => {
          throw new RequestError(503, 'request_failed')
        })
        await assert.rejects(() => f.dispatch(...push), /request_failed/)
        assert.deepEqual(f.state.pending?.reservation, reservation)
        f.power = 'stopped'
      }
      f.post('/transfers', reservation, () => {
        throw new RequestError(status, code)
      })
      const args = command === 'push' ? push : ['status']
      await assert.rejects(() => f.dispatch(...args), new RegExp(code))
      assert.isUndefined(f.state.pending)
      assert.equal(f.state.base, reservation.base)
      assert.deepInclude(await f.dispatch('status'), { outcome: 'active' })
      if (command === 'status') assert.equal(f.power, 'stopped')
      f.execute = async () => 0
      assert.equal(await f.dispatch(...execute), 0)
    })

  test('a reservation with {status} {code} stays locked for reconciliation')
    .with([
      { status: 413, code: 'request_failed' },
      { status: 413, code: 'artifact_overflow' },
      { status: 503, code: 'slice_limit' },
      { status: 409, code: 'key_reused' },
      { status: 422, code: 'manifest_mismatch' },
      { status: 429, code: 'rate_limited' },
      { status: 429, code: 'pending_limit' },
      { status: 503, code: 'artifact_quota' },
    ])
    .run(async ({ assert, cleanup }, { status, code }) => {
      const f = new ParticipantFixture(cleanup)
      const reservation = f.commitSlice(128)
      f.post('/transfers', reservation, () => {
        throw new RequestError(status, code)
      })
      await assert.rejects(() => f.dispatch('push', '--key', reservation.key), new RegExp(code))
      assert.deepEqual(f.state.pending?.reservation, reservation)
      await assert.rejects(() => f.dispatch('release'), /Reconcile the receipt/)
    })

  test('screening {status} {code} leaves the draft {draft}')
    .with([
      { status: 409, code: 'reserved', draft: 'editable' },
      { status: 409, code: 'key_reused', draft: 'locked' },
      { status: 503, code: 'reserved', draft: 'locked' },
    ])
    .run(async ({ assert, cleanup }, { status, code, draft }) => {
      const f = new ParticipantFixture(cleanup, true)
      const { args } = await f.freshDecision()
      await f.dispatch(...args)
      const reservation = f.commitSlice(128)
      const { attempt, generation, key, tip } = reservation
      const transfer = randomUUID()
      f.post('/transfers', reservation, () => ({ id: transfer, state: 'ready', missing: [] }))
      const request = f.api.request
      f.api.request = async <T>(...params: Parameters<typeof request>) => {
        if (params[0] === '/missions/' + f.mission.slug + '/pushes' && params[1])
          throw new RequestError(status, code)
        return request<T>(...params)
      }
      await assert.rejects(() => f.dispatch('push', '--key', key), new RegExp(status + ' ' + code))
      if (draft === 'locked') {
        assert.deepInclude(f.state.pending, { key, tip, transfer, requesting: true })
        await assert.rejects(() => f.dispatch('release'), /Reconcile the receipt/)
        return
      }
      assert.isUndefined(f.state.pending)
      assert.isNull(f.state.base)
      f.execute = async () => 0
      assert.equal(await f.dispatch(...execute), 0)
      f.post('/attempts/' + attempt + '/release', { generation }, () => ({
        id: attempt,
        outcome: 'released',
        expiresAt: f.lease.expiresAt,
      }))
      assert.deepInclude(await f.dispatch('release'), { outcome: 'released' })
    })

  test('a transfer conflict during retry cannot retire an unanswered screening request', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup, true)
    const { attempt, generation, tip, key } = f.commitSlice(128)
    const transfer = randomUUID()
    const pending = f.journal({ tip, key, transfer, requesting: true })
    f.get('/pushes/' + transfer, () => {
      throw new RequestError(404, 'unknown_push')
    })
    f.get('/attempts/' + attempt + '/settlement', () => ({
      id: attempt,
      generation,
      settled: false,
    }))
    f.get('/transfers/' + transfer, () => {
      throw new RequestError(409, 'reserved')
    })
    await assert.rejects(() => f.dispatch('push'), /409 reserved/)
    assert.deepEqual(f.state.pending, pending)
  })

  test('a size error after allocation preserves the transfer and grant request', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const reservation = f.commitSlice(128)
    const { attempt, base, generation, key, tip } = reservation
    const transfer = randomUUID()
    f.post('/transfers', reservation, () => ({ id: transfer, state: 'ready', missing: [] }))
    const intent = { attempt, base, generation, key, tip, complete: false }
    f.post('/pushes', intent, () => {
      throw new RequestError(413, 'slice_limit')
    })
    await assert.rejects(() => f.dispatch('push', '--key', key), /slice_limit/)
    assert.deepEqual(f.state.pending, { ...intent, transfer, requesting: true })
  })

  test('a lost next draft reply preserves the confirmed push separately from the guest operation', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const reservation = f.commitSlice(128)
    const { attempt, base, generation, key, tip } = reservation
    const id = randomUUID()
    const receipt = { id, oid: tip, state: 'published', completion: 'open' }
    f.post('/transfers', reservation, () => ({ id: randomUUID(), state: 'ready', missing: [] }))
    f.post('/pushes', { attempt, base, generation, key, tip, complete: false }, () => receipt)
    f.post('/pushes/' + id + '/confirm', {}, () => {
      f.lease.base = tip
      return receipt
    })
    f.draftError = new OutcomeUnknown()
    await assert.rejects(
      () => f.dispatch('push', '--key', key),
      /recorded.*Do not repeat the push.*operation/
    )
    const operation = f.project.operation!
    assert.deepInclude(operation, { command: 'next draft', target: attempt })
    assert.deepInclude(await f.dispatch('status'), { base: tip, last: receipt, operation })
    assert.isUndefined(f.state.pending)
    await assert.rejects(() => f.dispatch('push'), /Unresolved next draft/)
    f.power = 'stopped'
    assert.deepEqual(await f.dispatch('recover', operation.id), {
      acknowledged: operation.id,
      replayed: false,
    })
    assert.deepInclude(f.state, { base: tip, last: receipt })
  })

  test('{command} retires an unsubmitted {path} push only after confirmed closure')
    .with(
      publicationPaths.flatMap((path) =>
        ['status', 'push'].map((command) => ({ ...path, command }))
      )
    )
    .run(async ({ assert, cleanup }, { screening, command }) => {
      const f = new ParticipantFixture(cleanup, screening)
      const { id, generation, base } = f.lease
      f.interruptedPublication()
      f.get('/attempts/' + id + '/settlement', () => ({ id, generation, settled: true }))
      if (command === 'push')
        await assert.rejects(() => f.dispatch('push'), /Attempt closed before publication/)
      else assert.deepInclude(await f.dispatch('status'), { outcome: 'lease_lost', base })
      assert.isUndefined(f.state.pending)
      assert.deepInclude(await f.dispatch('status'), { outcome: 'lease_lost', base })
      assert.equal(f.power, 'stopped')
    })

  test('a second direct confirmation reporting {state} with {retry} keeps the journal')
    .with([
      { state: 'admitted', retry: 'push_same_tip' },
      { state: 'requested', retry: 'confirm' },
    ])
    .run(async ({ assert, cleanup }, { state, retry }) => {
      const f = new ParticipantFixture(cleanup)
      const { id, generation } = f.lease
      const { id: receiptId, oid, pending, respond } = f.interruptedPublication()
      const receipt = { id: receiptId, oid, state, retry }
      f.get('/attempts/' + id + '/settlement', () => {
        respond(() => receipt)
        return { id, generation, settled: true }
      })
      assert.deepEqual(await f.dispatch('status'), receipt)
      assert.deepInclude(f.state, { outcome: 'active', pending })
    })

  test('a late {path} publication wins the race with settlement')
    .with(publicationPaths)
    .run(async ({ assert, cleanup }, { screening }) => {
      const f = new ParticipantFixture(cleanup, screening)
      const { id, generation } = f.lease
      const { id: receiptId, oid, respond } = f.interruptedPublication()
      const receipt = { id: receiptId, oid, state: 'published', completion: 'completed' }
      f.get('/attempts/' + id + '/settlement', () => {
        respond(() => receipt)
        return { id, generation, settled: true }
      })
      assert.deepEqual(await f.dispatch('status'), receipt)
      assert.deepInclude(f.state, { base: oid, last: receipt, outcome: 'completed' })
      assert.isUndefined(f.state.pending)
      assert.equal(f.power, 'stopped')
    })

  test('a failed second {path} receipt lookup preserves the original journal')
    .with(publicationPaths)
    .run(async ({ assert, cleanup }, { screening }) => {
      const f = new ParticipantFixture(cleanup, screening)
      const { id, generation } = f.lease
      const { pending, respond } = f.interruptedPublication()
      f.get('/attempts/' + id + '/settlement', () => {
        respond(() => {
          throw new RequestError(404, 'request_failed')
        })
        return { id, generation, settled: true }
      })
      await assert.rejects(() => f.dispatch('status'), /request_failed/)
      assert.deepInclude(f.state, { outcome: 'active', pending })
    })

  test('an unresolved {path} submission stays locked when settlement {reason}')
    .with([
      { path: 'screened', reason: 'fails', result: null },
      { path: 'direct', reason: 'names another attempt', result: { id: randomUUID() } },
      { path: 'screened', reason: 'names another generation', result: { generation: 99 } },
      { path: 'direct', reason: 'is malformed', result: { settled: 'true' } },
    ])
    .run(async ({ assert, cleanup }, { path, result }) => {
      const f = new ParticipantFixture(cleanup, path === 'screened')
      const { id, generation } = f.lease
      const { pending } = f.interruptedPublication()
      f.get('/attempts/' + id + '/settlement', () => {
        if (!result) throw new RequestError(403, 'revoked_agent')
        return { id, generation, settled: true, ...result }
      })
      await assert.rejects(
        () => f.dispatch('status'),
        /revoked_agent|Unexpected attempt settlement/
      )
      assert.deepInclude(f.state, { outcome: 'active', pending })
      assert.equal(f.power, 'stopped')
    })

  test('a live screened request still reports the reserved transfer', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup, true)
    const { id, generation } = f.lease
    const { pending, id: transferId } = f.interruptedPublication()
    const transfer = { id: transferId, state: 'ready', missing: [] }
    f.get('/attempts/' + id + '/settlement', () => ({ id, generation, settled: false }))
    f.get('/transfers/' + transferId, () => transfer)
    assert.deepInclude(await f.dispatch('status'), { outcome: 'active', transfer })
    assert.deepEqual(f.state.pending, pending)
    assert.equal(f.power, 'stopped')
  })

  test('status reports a {$self} confirmation conflict without retrying Git')
    .with(['held', 'unattributed', 'rejected'])
    .run(async ({ assert, cleanup }, state) => {
      const f = new ParticipantFixture(cleanup)
      const id = randomUUID()
      const { tip: oid } = f.journal({ id })
      const receipt = { id, oid, state }
      f.post('/pushes/' + id + '/confirm', {}, () => {
        throw new RequestError(409, 'request_failed', receipt)
      })
      assert.deepEqual(await f.dispatch('status'), receipt)
      assert.equal(f.state.pending?.id, state === 'rejected' ? undefined : id)
      assert.equal(f.power, 'stopped')
    })

  test('a request key conflict cannot release a lost grant', async ({ assert, cleanup }) => {
    const f = new ParticipantFixture(cleanup)
    const { requesting, ...intent } = f.journal({ requesting: true })
    f.post('/pushes', intent, () => {
      throw new RequestError(409, 'key_reused')
    })
    await assert.rejects(() => f.dispatch('status'), /key_reused/)
    assert.deepEqual(f.state.pending, { ...intent, requesting })
  })

  test('an expired attempt with no grant can leave the pending state', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const { requesting, ...intent } = f.journal({ requesting: true })
    f.post('/pushes', intent, () => {
      throw new RequestError(409, 'lease_lost')
    })
    await assert.rejects(() => f.dispatch('status'), /lease_lost/)
    assert.isUndefined(f.state.pending)
  })

  test('status observes an expired lease without waking the VM', async ({ assert, cleanup }) => {
    const f = new ParticipantFixture(cleanup)
    f.resumeError = new RequestError(409, 'lease_lost')
    assert.deepInclude(await f.dispatch('status'), { outcome: 'lease_lost' })
    assert.equal(f.state.outcome, 'lease_lost')
    assert.equal(f.power, 'stopped')
  })

  test('a reservation before dispatch can be retired after the server reports lease loss', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    f.journal({ transfer: randomUUID() })
    f.resumeError = new RequestError(409, 'lease_lost')
    assert.deepInclude(await f.dispatch('status'), { outcome: 'lease_lost' })
    assert.isUndefined(f.state.pending)
    assert.equal(f.power, 'stopped')
  })

  test('a failed lease lookup preserves the local attempt', async ({ assert, cleanup }) => {
    const f = new ParticipantFixture(cleanup)
    f.resumeError = new RequestError(503, 'request_failed')
    await assert.rejects(() => f.dispatch('status'), /request_failed/)
    assert.equal(f.state.outcome, 'active')
  })

  test('a rejected screening parent releases its unsubmitted child without replay on {$self}')
    .with(['status', 'push'])
    .run(async ({ assert, cleanup }, command) => {
      const f = new ParticipantFixture(cleanup, true)
      const parent = 'b'.repeat(40)
      const base = f.lease.base
      const original = { branch: 'a'.repeat(40), hypothesis: 'First prediction' }
      f.save(original)
      const submission = randomUUID()
      f.journal({ tip: parent, transfer: submission, hypothesis: 'Private prediction' })
      f.get('/pushes/' + submission, () => ({ id: submission, oid: parent, state: 'pending' }))
      await f.dispatch('status')
      assert.deepInclude(f.state, {
        base: parent,
        branch: parent,
        hypothesis: 'Private prediction',
      })
      const transfer = randomUUID()
      f.journal({ transfer })
      f.get('/pushes/' + transfer, () => {
        throw new RequestError(404, 'unknown_push')
      })
      const rejected = { id: submission, oid: parent, base, state: 'rejected' }
      f.get('/pushes?attempt=' + f.lease.id, () => ({
        outcome: 'active',
        submissions: [rejected],
      }))
      if (command === 'push')
        await assert.rejects(() => f.dispatch(command), /invalidated the parent/)
      else {
        const status = await f.dispatch(command)
        assert.deepInclude(status, { ...original, base, last: rejected })
        assert.notInclude(JSON.stringify(status), 'Private prediction')
      }
      assert.deepInclude(f.state, { ...original, base, last: rejected })
      assert.isUndefined(f.state.pending)
      assert.equal(f.power, 'stopped')
    })

  test('a child queued during the screening lookup retains its original transfer', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup, true)
    const parent = 'b'.repeat(40)
    const transfer = randomUUID()
    f.save({ base: parent, screening: true })
    const pending = f.journal({ transfer, requesting: true })
    const submissions = [{ id: randomUUID(), oid: parent, base: f.lease.base, state: 'rejected' }]
    f.get('/pushes/' + transfer, () => {
      // The child becomes visible between the receipt lookup and the attempt history.
      submissions.push({ id: transfer, oid: pending.tip, base: parent, state: 'blocked' })
      throw new RequestError(404, 'unknown_push')
    })
    f.get('/pushes?attempt=' + f.lease.id, () => ({ outcome: 'active', submissions }))
    await assert.rejects(() => f.dispatch('status'), /Screening changed/)
    assert.deepEqual(f.state.pending, pending)
  })

  test('an earlier rejection cannot undo a later screening of the same commit', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup, true)
    const oid = 'b'.repeat(40)
    const base = f.lease.base
    f.save({ base: oid, screening: true })
    const submissions = [
      { id: randomUUID(), oid, base, state: 'rejected' },
      { id: randomUUID(), oid, base, state: 'pending' },
    ]
    f.get('/pushes?attempt=' + f.lease.id, () => ({ outcome: 'active', submissions }))
    assert.deepInclude(await f.dispatch('status'), { base: oid, submissions })
    assert.equal(f.state.base, oid)
  })

  test('a late heartbeat preserves a publication reconciled while renewal was in flight', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const { id: attempt, base, generation } = f.lease
    const id = randomUUID()
    const tip = 'c'.repeat(40)
    const receipt = { id, oid: tip, state: 'published' }
    f.save({ pending: { id, key: randomUUID(), attempt, base, generation, tip, complete: false } })
    f.post('/pushes/' + id + '/confirm', {}, () => receipt)
    f.post('/attempts/' + attempt + '/renew', { generation }, async () => {
      await f.dispatch('status')
      return { id: attempt, expiresAt: '2099-01-03T00:00:00Z' }
    })
    await f.dispatch('heartbeat')
    assert.deepInclude(f.state, { base: tip, last: receipt, expiresAt: '2099-01-03T00:00:00Z' })
    assert.isUndefined(f.state.pending)
    assert.equal(f.power, 'stopped')
  })

  test('status identifies the script running on this attempt', async ({ assert, cleanup }) => {
    const f = new ParticipantFixture(cleanup)
    assert.plan(2)
    f.execute = async () => {
      const operation = f.project.operation
      assert.deepInclude(operation, { command: 'run', target: f.lease.id })
      assert.deepInclude(await f.dispatch('status'), { operation })
      return 0
    }
    await f.dispatch(...run)
  })

  test('heartbeat renews the lease during a running script', async ({ assert, cleanup }) => {
    const f = new ParticipantFixture(cleanup)
    const { id, generation } = f.lease
    const expiresAt = '2099-01-02T00:00:00Z'
    f.post('/attempts/' + id + '/renew', { generation }, () => ({ id, expiresAt }))
    f.execute = async () => {
      await f.dispatch('heartbeat')
      return 0
    }
    await f.dispatch(...run)
    assert.equal(f.state.expiresAt, expiresAt)
  })

  test('a running script blocks {command} on the same workspace')
    .with([
      { command: 'exec', args: execute },
      { command: 'release', args: ['release'] },
    ])
    .run(async ({ assert, cleanup }, { args }) => {
      const f = new ParticipantFixture(cleanup)
      assert.plan(1)
      f.execute = async () => {
        f.execute = async () => {
          throw new Error('Overlapping guest command')
        }
        await assert.rejects(() => f.dispatch(...args), LockBusy)
        return 0
      }
      await f.dispatch(...run)
    })

  test('a completed script releases the workspace after a nonzero exit', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    f.execute = async () => 23
    await f.dispatch(...run)
    assert.isUndefined(f.project.operation)
    f.execute = async () => 0
    assert.equal(await f.dispatch(...execute), 0)
  })

  test('a known rejection releases the work lock without requiring recovery', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    f.execute = async () => {
      throw new GuestRejected('Command refused')
    }
    await assert.rejects(() => f.dispatch(...execute), GuestRejected)
    f.execute = async () => 0
    assert.equal(await f.dispatch(...execute), 0)
    assert.isUndefined(f.project.operation)
  })

  test('status identifies the unresolved execution after a lost result', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const operation = await f.loseExecutionResult(assert)
    assert.deepInclude(operation, { command: 'exec', target: f.lease.id })
    assert.deepInclude(await f.dispatch('status'), { operation })
  })

  test('a lost execution result blocks a new script', async ({ assert, cleanup }) => {
    const f = new ParticipantFixture(cleanup)
    const operation = await f.loseExecutionResult(assert)
    await assert.rejects(() => f.dispatch(...run), /Unresolved exec/)
    assert.deepEqual(f.project.operation, operation)
  })

  test('a replacement device can acknowledge a stopped operation without inheriting the lease', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const operation = await f.loseExecutionResult(assert)
    const previous = randomUUID()
    f.save({ agent: previous })
    const target = ['--attempt', f.lease.id]
    await assert.rejects(() => f.dispatch('ls'), /Select --attempt/)
    assert.deepEqual(await f.dispatch(...target, 'ls'), {
      path: '.',
      entries: [],
      truncated: false,
    })
    assert.deepEqual(f.project.operation, operation)
    await assert.rejects(() => f.dispatch(...target, ...execute), /Unresolved exec/)
    await assert.rejects(() => f.dispatch(...target, 'recover', operation.id), /vm stop/)
    f.power = 'stopped'
    assert.deepEqual(await f.dispatch(...target, 'recover', operation.id), {
      acknowledged: operation.id,
      replayed: false,
    })
    assert.isUndefined(f.project.operation)
    assert.equal(f.state.agent, previous)
    await assert.rejects(() => f.dispatch(...target, 'ls'), /another device/)
    await assert.rejects(() => f.dispatch(...target, ...execute), /another device/)
    await assert.rejects(() => f.dispatch(...target, 'heartbeat'), /another device/)
    await assert.rejects(() => f.dispatch('resume', f.lease.id), /another device/)
    assert.equal(f.power, 'stopped')
    await f.dispatch('vm', 'start')
    assert.equal(f.power, 'running')
  })

  test('removal preserves a screened draft after release when {reason}')
    .with([
      { reason: 'publication is unresolved', result: { settled: false } },
      { reason: 'the attempt differs', result: { id: randomUUID() } },
      { reason: 'the generation differs', result: { generation: 99 } },
    ])
    .run(async ({ assert, cleanup }, { result }) => {
      const f = new ParticipantFixture(cleanup, true)
      const { id, generation } = f.lease
      const { transfer, tip } = f.journal({ transfer: randomUUID() })
      f.get('/pushes/' + transfer, () => ({ id: transfer, oid: tip, state: 'pending' }))
      await f.dispatch('status')
      f.post('/attempts/' + id + '/release', { generation }, () => ({ id, outcome: 'released' }))
      await f.dispatch('release')
      f.get('/attempts/' + id + '/settlement?base=' + tip, () => ({
        id,
        generation,
        settled: true,
        ...result,
      }))
      await assert.rejects(() => f.dispatch('vm', 'remove', 'local:1'), /outstanding work/)
      assert.equal(f.state.base, tip)
      assert.equal(f.state.outcome, 'released')
    })

  test(
    'removing a direct draft marked {outcome} on the {device} device requires coordinator settlement'
  )
    .with([
      { device: 'current', outcome: 'released' },
      { device: 'previous', outcome: 'lease_lost' },
      { device: 'current', outcome: 'active' },
      { device: 'previous', outcome: 'active' },
    ])
    .run(async ({ assert, cleanup }, { device, outcome }) => {
      const f = new ParticipantFixture(cleanup)
      const { id, generation } = f.lease
      const agent = device === 'previous' ? randomUUID() : f.project.agent
      f.save({ agent, outcome })
      const path = '/attempts/' + id + '/settlement'
      f.get(path, () => ({ id, generation, settled: false }))
      await assert.rejects(() => f.dispatch('vm', 'remove', 'local:1'), /outstanding work/)
      assert.equal(f.state.outcome, outcome)
      f.get(path, () => ({ id, generation, settled: true }))
      f.onRemove = () => {
        assert.equal(f.state.outcome, outcome === 'active' ? 'lease_lost' : outcome)
        assert.equal(f.state.agent, agent)
      }
      assert.deepEqual(await f.dispatch('vm', 'remove', 'local:1'), { removed: 'local:1' })
    })

  test('a replacement device can settle a lost direct publication reply without taking over the attempt', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const agent = randomUUID()
    f.save({ agent })
    const id = randomUUID()
    const { tip: oid, attempt, generation } = f.journal({ id, requesting: true, complete: true })
    const path = '/attempts/' + attempt + '/settlement?base=' + oid
    f.get(path, () => ({ id: attempt, generation, settled: false }))
    await assert.rejects(() => f.dispatch('vm', 'remove', 'local:1'), /outstanding work/)
    assert.equal(f.state.pending?.id, id)
    f.get(path, () => ({ id: attempt, generation, settled: true }))
    const receipt = { id, oid, state: 'published', visible: true, completion: 'completed' }
    let limited = true
    f.get('/pushes/' + id + '?attempt=' + attempt, () => {
      if (!limited) return receipt
      limited = false
      throw new RequestError(429, 'rate_limited', undefined, 1)
    })
    f.onRemove = () => {
      assert.isUndefined(f.state.pending)
      assert.deepInclude(f.state, { agent, last: receipt, base: oid, outcome: 'completed' })
    }
    assert.deepEqual(await f.dispatch('vm', 'remove', 'local:1'), { removed: 'local:1' })
  }).timeout(5000)

  test('a replacement device keeps a closed direct journal when {reason}')
    .with([
      { reason: 'the receipt ID differs', change: { id: randomUUID() } },
      { reason: 'the commit differs', change: { oid: 'c'.repeat(40) } },
      { reason: 'the publication is restricted', change: { visible: false } },
      { reason: 'a publication is pending', change: { state: 'admitted' } },
    ])
    .run(async ({ assert, cleanup }, { change }) => {
      const f = new ParticipantFixture(cleanup)
      f.save({ agent: randomUUID() })
      const id = randomUUID()
      const pending = f.journal({ id, requesting: true, complete: true })
      const { attempt, generation, tip: oid } = pending
      f.get('/attempts/' + attempt + '/settlement?base=' + oid, () => ({
        id: attempt,
        generation,
        settled: true,
      }))
      f.get('/pushes/' + id + '?attempt=' + attempt, () => ({
        id,
        oid,
        state: 'published',
        visible: true,
        ...change,
      }))
      await assert.rejects(
        () => f.dispatch('vm', 'remove', 'local:1'),
        /outstanding receipts|identity changed/
      )
      assert.deepEqual(f.state.pending, pending)
      assert.equal(f.state.base, f.lease.base)
    })

  test('recover refuses to clear an unresolved operation when {reason}')
    .with([
      {
        reason: 'the operation ID differs',
        power: 'stopped',
        id: randomUUID(),
        error: /exact unresolved/,
      },
      { reason: 'the VM is running', power: 'running', error: /vm stop/ },
    ])
    .run(async ({ assert, cleanup }, { power, id, error }) => {
      const f = new ParticipantFixture(cleanup)
      const operation = await f.loseExecutionResult(assert)
      f.power = power
      await assert.rejects(() => f.dispatch('recover', id ?? operation.id), error)
      assert.deepEqual(f.project.operation, operation)
    })

  test('recover acknowledges the exact operation on a stopped VM without replay', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const operation = await f.loseExecutionResult(assert)
    f.power = 'stopped'
    assert.deepEqual(await f.dispatch('recover', operation.id), {
      acknowledged: operation.id,
      replayed: false,
    })
    assert.equal(f.power, 'stopped')
    assert.isUndefined(f.project.operation)
  })
})
