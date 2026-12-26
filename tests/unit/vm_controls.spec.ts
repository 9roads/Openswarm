import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import MissionDisk from '#tests/helpers/mission_vm'
import ParticipantFixture, { pausedDisk } from '#tests/helpers/participant_fixture'
import { RequestError } from '../../cli/client.js'
import MissionVm from '../../cli/sandbox.js'
import Workspace, { State, MissionWorkspace } from '../../cli/workspace.js'

test.group('Installation-wide VM controls', () => {
  test('a join holding an old registration never creates an untracked VM', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    disk.register('os-' + '0'.repeat(24))
    await assert.rejects(() => disk.mission.open('join'), /identity changed/)
    assert.equal(disk.power, 'missing')
    assert.isFalse(existsSync(disk.workspace.vm))
  })

  test('another agent completing join prevents provisioning a missing disk', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    const { directory, record, vm } = disk.workspace
    State.save(join(directory, 'registration'), { ...record, joined: true })
    await assert.rejects(() => disk.mission.open('join'), /Missing VM registration/)
    assert.equal(disk.power, 'missing')
    assert.isFalse(existsSync(vm))
  })

  test('ten concurrent agents provision one shared VM', async ({ assert, cleanup }) => {
    const { mission } = new ParticipantFixture(cleanup)
    const disk = new MissionDisk(cleanup, mission)
    const { api, owner } = disk.workspace.record
    const agents = Array.from({ length: 10 }, (_, index) => {
      const registry = new Workspace(
        api,
        { owner, agent: randomUUID() },
        disk.root,
        'agent-' + index
      )
      return new MissionVm(registry.register(mission), disk)
    })
    await Promise.all(agents.map((vm) => vm.open('join')))
    const live = await Promise.all(agents.map((vm) => vm.status()))
    assert.deepEqual([...new Set(live.map((status) => status.id))], [disk.id])
    assert.isTrue(live.every((status) => status.status === 'running' && status.provisioned))
  }).timeout(15000)

  test('a manual stop holds across agents until an explicit restart', async ({
    assert,
    cleanup,
  }) => {
    const { mission } = new ParticipantFixture(cleanup)
    const disk = new MissionDisk(cleanup, mission)
    const { api, owner } = disk.workspace.record
    const named = new Workspace(api, { owner, agent: randomUUID() }, disk.root, 'north')
    const peer = new MissionVm(named.register(mission), disk)
    await disk.join()
    await MissionVm.stopLocal(api, { mission: mission.slug }, disk, disk.root)
    await assert.rejects(() => peer.open('wake'), /stopped manually/)
    await peer.open('start')
    const restarted = await disk.mission.status()
    assert.equal(restarted.status, 'running')
    assert.equal(restarted.id, disk.id)
  })

  test('offline stop leaves the running VM alone for an unknown investigation', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    await assert.rejects(
      () =>
        MissionVm.stopLocal(disk.workspace.record.api, { attempt: randomUUID() }, disk, disk.root),
      /Specify the registered/
    )
    assert.equal(disk.power, 'running')
  })

  test('an offline stop can locate the shared VM by a named investigation', async ({
    assert,
    cleanup,
  }) => {
    const { mission, state } = new ParticipantFixture(cleanup)
    const disk = new MissionDisk(cleanup, mission)
    const { api, owner } = disk.workspace.record
    const registry = new Workspace(api, { owner, agent: randomUUID() }, disk.root, 'north')
    const project = registry.register(mission)
    await disk.join()
    State.save(project.path(state.id), {
      ...state,
      workspace: project.record.id,
      agent: project.agent,
    })
    await MissionVm.stopLocal(api, { attempt: state.id }, disk, disk.root)
    assert.equal(disk.power, 'stopped')
  })

  test('a shared VM cannot be removed while a named agent is computing', async ({
    assert,
    cleanup,
  }) => {
    assert.plan(2)
    const owner = new ParticipantFixture(cleanup)
    const peer = owner.sibling('north')
    peer.execute = async () => {
      await assert.rejects(() => owner.dispatch('vm', 'remove', 'local:1'), /in progress/)
      return 0
    }
    assert.equal(await peer.dispatch('exec', '--', 'git', 'status'), 0)
  })

  test('a lost operation in a named agent blocks shared removal', async ({ assert, cleanup }) => {
    const owner = new ParticipantFixture(cleanup)
    const peer = owner.sibling('north')
    const operation = await peer.loseExecutionResult(assert)
    await assert.rejects(
      () => owner.dispatch('vm', 'remove', 'local:1'),
      new RegExp(
        'Resolve outstanding operations.*--agent north.*' + operation.id + '.*' + operation.target
      )
    )
    assert.deepEqual(peer.project.operation, operation)
  })

  test('shared removal preserves the outstanding lease in {profile}')
    .with([{ profile: 'north' }, { profile: 'south' }] as const)
    .run(async ({ assert, cleanup }, { profile }) => {
      const owner = new ParticipantFixture(cleanup)
      const agents = { north: owner.sibling('north'), south: owner.sibling('south') }
      for (const agent of [owner, agents.north, agents.south]) {
        const { id, generation } = agent.lease
        owner.get('/attempts/' + id + '/settlement', () => ({
          id,
          generation,
          settled: agent.project.profile !== profile,
        }))
      }
      await assert.rejects(
        () => owner.dispatch('vm', 'remove', 'local:1'),
        new RegExp('outstanding work.*--agent ' + profile + '.*' + agents[profile].lease.id)
      )
      assert.equal(agents[profile].state.outcome, 'active')
    })

  test('removal is blocked while an agent reads screening history', async ({ assert, cleanup }) => {
    const owner = new ParticipantFixture(cleanup, true)
    const peer = owner.sibling('north')
    peer.save({ screening: true, base: null })
    const reading = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<void>()
    peer.get('/pushes?attempt=' + peer.lease.id, async () => {
      reading.resolve()
      await reply.promise
      return { outcome: 'released', submissions: [] }
    })
    const status = peer.dispatch('status')
    await reading.promise
    try {
      await assert.rejects(() => owner.dispatch('vm', 'remove', 'local:1'), /in progress/)
    } finally {
      reply.resolve()
    }
    assert.deepInclude(await status, { outcome: 'released' })
  })

  test('late status cannot restore an archived journal after rejoining the mission', async ({
    assert,
    cleanup,
  }) => {
    const owner = new ParticipantFixture(cleanup, true)
    const peer = owner.sibling('north')
    const { record, directory, stateRoot } = owner.project
    const registry = new Workspace(
      record.api,
      { owner: record.owner, agent: owner.project.agent },
      stateRoot
    )
    owner.save({ screening: true, base: null })
    const status = Promise.withResolvers<unknown>()
    const { id, generation } = owner.lease
    owner.get('/attempts/' + id + '/settlement', () => ({ id, generation, settled: true }))
    owner.get('/attempts/' + peer.lease.id + '/settlement', () => {
      // Removal already holds the publication lock. Status can only proceed after archival.
      status.resolve(owner.dispatch('status'))
      return { id: peer.lease.id, generation: peer.lease.generation, settled: true }
    })
    owner.onRemove = () => {
      renameSync(directory, join(stateRoot, 'archived'))
      registry.register(owner.mission)
    }
    await owner.dispatch('vm', 'remove', 'local:1')
    await assert.rejects(() => status.promise, /VM identity changed/)
    const current = registry.resolve(owner.mission.slug)
    assert.notEqual(current.record.name, record.name)
    assert.isEmpty(current.attempts())
  })

  test('a delayed {command} response cannot write into a replacement registration')
    .with([
      { command: 'changes', args: ['--reader', 'board'], path: '/changes?since=0' },
      { command: 'decide', args: ['--key', 'first-draw'], path: '/explore?offset=0' },
    ])
    .run(async ({ assert, cleanup }, { command, args, path }) => {
      const owner = new ParticipantFixture(cleanup)
      const peer = owner.sibling('north')
      const { record, stateRoot, directory } = peer.project
      const registry = new Workspace(
        record.api,
        { owner: record.owner, agent: peer.project.agent },
        stateRoot,
        'north'
      )
      const waiting = Promise.withResolvers<void>()
      const reply = Promise.withResolvers<void>()
      peer.get(path, async () => {
        waiting.resolve()
        await reply.promise
        return { cursor: '42', research: { exploration: { probability: 1, sample: 1 } } }
      })
      const pending = peer.dispatch(command, ...args)
      await waiting.promise
      for (const { lease } of [owner, peer]) {
        const { id, generation } = lease
        owner.get('/attempts/' + id + '/settlement', () => ({ id, generation, settled: true }))
      }
      owner.onRemove = () => {
        renameSync(directory, join(stateRoot, 'archived'))
        registry.register(owner.mission)
      }
      try {
        await owner.dispatch('vm', 'remove', 'local:1')
      } finally {
        reply.resolve()
      }
      await assert.rejects(() => pending, /identity changed/)
      const current = registry.resolve(record.slug)
      assert.isEmpty(
        readdirSync(current.journal).filter((file) => /^(cursor-|swarm-decision-)/.test(file))
      )
    })

  test('settled work from every agent allows shared removal', async ({ assert, cleanup }) => {
    const owner = new ParticipantFixture(cleanup)
    const agents = [owner, owner.sibling('north'), owner.sibling('south')]
    for (const { lease } of agents) {
      const { id, generation } = lease
      owner.get('/attempts/' + id + '/settlement', () => ({ id, generation, settled: true }))
    }
    owner.onRemove = () => {}
    assert.deepEqual(await owner.dispatch('vm', 'remove', 'local:1'), { removed: 'local:1' })
    assert.deepEqual(
      agents.map((a) => a.state.outcome),
      ['lease_lost', 'lease_lost', 'lease_lost']
    )
  })

  test('continues a long settlement check after a short rate limit', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const { id, generation } = f.lease
    f.save({ agent: randomUUID() })
    // Allow for millisecond truncation in the Node timer.
    let availableAt: number | undefined
    f.get('/attempts/' + id + '/settlement', () => {
      const now = performance.now()
      availableAt ??= now + 990
      if (now < availableAt) throw new RequestError(429, 'rate_limited', undefined, 1)
      return { id, generation, settled: true }
    })
    f.onRemove = () => {}
    assert.deepEqual(await f.dispatch('vm', 'remove', 'local:1'), { removed: 'local:1' })
    assert.equal(f.state.outcome, 'lease_lost')
  }).timeout(5000)

  test('preserves the VM when a settlement check hits {reason}')
    .with([
      { reason: 'an unspecified backoff', delays: [undefined] },
      { reason: 'a long backoff', delays: [61] },
      { reason: 'repeated throttling', delays: [1, 1] },
    ])
    .run(async ({ assert, cleanup }, { delays }) => {
      const f = new ParticipantFixture(cleanup)
      f.save({ agent: randomUUID() })
      const original = f.state
      const limits = [...delays]
      f.get('/attempts/' + original.id + '/settlement', () => {
        if (limits.length) throw new RequestError(429, 'rate_limited', undefined, limits.shift())
        return { id: original.id, generation: original.generation, settled: true }
      })
      await assert.rejects(() => f.dispatch('vm', 'remove', 'local:1'), /rate_limited/)
      assert.deepEqual(f.state, original)
    })
    .timeout(5000)

  test('a paused mission permits explicit inspection of a stopped disk without enabling work', async ({
    assert,
    cleanup,
  }) => {
    const { disk, dispatch } = pausedDisk(cleanup)
    await assert.rejects(() => dispatch('vm', 'start'), /Guest operation unavailable/)
    assert.equal(disk.power, 'missing')
    await disk.join()
    await disk.mission.stop()
    assert.equal(disk.power, 'stopped')
    const status = await dispatch('vm', 'start')
    assert.deepInclude(status, {
      id: disk.id,
      manualStop: false,
      verified: true,
      status: 'running',
    })
    assert.property(status, 'notice')
    await disk.mission.stop()
    assert.isTrue(disk.state.manualStop)
  })

  test('a paused mission refuses {command} on a disk restarted for inspection')
    .with([
      { command: 'exec', args: ['--', 'git', 'status'] },
      { command: 'run', args: ['research/test.py'] },
      { command: 'write', args: ['swarm.json'] },
      { command: 'resume', args: [] },
    ])
    .run(async ({ assert, cleanup }, { command, args }) => {
      const { disk, dispatch, lease } = pausedDisk(cleanup)
      await disk.join()
      await disk.mission.stop()
      const status = await dispatch('vm', 'start')
      assert.deepInclude(status, { id: disk.id, status: 'running' })
      const input = command === 'resume' ? [lease.id] : args
      await assert.rejects(() => dispatch(command, ...input), /Guest operation unavailable/)
      assert.equal(disk.power, 'running')
      assert.isUndefined(disk.workspace.operation)
    })

  test('offline stop finds the actual running disk after an interrupted boot', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    const { api, slug } = disk.workspace.record
    const owner = randomUUID()
    const id = Workspace.id(api, owner, slug)
    const old = new MissionWorkspace(
      { ...disk.workspace.record, id, owner, name: 'os-' + 'e'.repeat(24) },
      randomUUID(),
      disk.root
    )
    State.save(join(State.privateDirectory(old.directory), 'registration'), old.record)
    State.save(old.vm, { ...disk.state, id: 'local:old' })
    State.save(join(disk.root, 'last-vm'), id)
    const local = await disk.ready()
    const vm = await local.get(disk.name)
    const page = await local.list()
    local.list = async () => ({ ...page, sandboxes: [vm] })
    disk.ready = async () => local

    const result = await MissionVm.stopLocal(api, { mission: slug }, disk, disk.root)
    assert.equal(result.id, disk.id)
    assert.equal(disk.power, 'stopped')
    assert.isTrue(disk.state.manualStop)
    assert.isFalse(State.read<{ manualStop: boolean }>(old.vm).manualStop)
  })

  test('waiting for resize confirmation leaves shutdown available', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    await disk.mission.stop()
    const { mission } = new ParticipantFixture(cleanup)
    const other = new MissionDisk(cleanup, mission, disk)
    other.id = 'local:2'
    await other.join()
    assert.equal(other.power, 'running')
    const ready = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<void>()
    class Interactive extends MissionVm {
      protected override async confirm() {
        ready.resolve()
        await answer.promise
      }
    }
    const resize = new Interactive(disk.workspace, disk).configure({ memory: '5GiB' })
    await ready.promise
    try {
      const { api, slug } = other.workspace.record
      const stopped = await MissionVm.stopLocal(api, { mission: slug }, other, disk.root)
      assert.equal(stopped.id, other.id)
      assert.equal(stopped.status, 'stopped')
      assert.equal(other.power, 'stopped')
      assert.isTrue(other.state.manualStop)
      assert.equal(disk.state.limits.memoryMiB, 4096)
    } finally {
      answer.resolve()
    }
    const result = await resize
    assert.isTrue(result.changed)
    assert.equal(disk.state.limits.memoryMiB, 5120)
  })

  test('rejects a stale proposal after another resize during confirmation', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    await disk.mission.stop()
    class Interactive extends MissionVm {
      protected override async confirm() {
        await disk.mission.configure({ memory: '2GiB' })
      }
    }
    const resize = new Interactive(disk.workspace, disk).configure({ memory: '5GiB' })
    await assert.rejects(() => resize, /changed during confirmation/)
    assert.equal(disk.state.limits.memoryMiB, 2048)
  })
})
